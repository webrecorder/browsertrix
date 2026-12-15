import { localized, msg, str } from "@lit/localize";
import { Task } from "@lit/task";
import clsx from "clsx";
import { merge } from "immutable";
import { css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { cache } from "lit/directives/cache.js";
import { repeat } from "lit/directives/repeat.js";
import { when } from "lit/directives/when.js";
import queryString from "query-string";

import type {
  CrawlsPageChangeDetail,
  SelectionChangeDetail,
} from "./collection-workflow-list";

import { BtrixElement } from "@/classes/BtrixElement";
import type { Dialog } from "@/components/ui/dialog";
import { parsePage, type PageChangeEvent } from "@/components/ui/pagination";
import type { ArchivedItemCheckedEvent } from "@/features/archived-items/archived-item-list/types";
import type {
  FilterBy,
  FilterChangeEventDetail,
  SearchValues,
  SortBy,
  SortChangeEventDetail,
  SortOptions,
} from "@/features/archived-items/item-list-controls";
import { dialogClassesForHeader, dialogLabel } from "@/layouts/dialogHeader";
import { emptyMessage } from "@/layouts/emptyMessage";
import { OrgTab } from "@/routes";
import { AnalyticsTrackEvent } from "@/trackEvents";
import type {
  APIPaginatedList,
  APIPaginationQuery,
  APISortQuery,
} from "@/types/api";
import type { ArchivedItem, Crawl, Upload, Workflow } from "@/types/crawler";
import { SortDirection } from "@/types/utils";
import { FeatureName, track } from "@/utils/analytics";
import { isApiError } from "@/utils/api";
import { settingsForDuplicate } from "@/utils/crawl-workflows/settingsForDuplicate";
import { finishedCrawlStates, isCrawl } from "@/utils/crawler";
import { stopProp } from "@/utils/events";
import { computeSelectionDelta } from "@/utils/nested-selection-difference";
import { pluralOf } from "@/utils/pluralize";
import { tw } from "@/utils/tailwind";
import { type SectionsEnum } from "@/utils/workflow";

const TABS = ["crawl", "upload"] as const;
type Tab = (typeof TABS)[number];
const searchKeys = ["name", "firstSeed"] as const;
const crawlSortOptions: SortOptions = [
  {
    // NOTE "finished" field doesn't exist in crawlconfigs,
    // `lastRun` is used instead
    field: "finished",
    label: msg("Crawl Finished"),
    defaultDirection: -1,
  },
  {
    field: "firstSeed",
    label: msg("Crawl Start URL"),
    defaultDirection: 1,
  },
];
const uploadSortOptions: SortOptions = [
  {
    field: "finished",
    label: msg("Date Created"),
    defaultDirection: -1,
  },
  {
    field: "fileSize",
    label: msg("File Size"),
    defaultDirection: -1,
  },
];
const COLLECTION_ITEMS_MAX = 1000;
const DEFAULT_PAGE_SIZE = 10;

@customElement("btrix-collection-items-dialog")
@localized()
export class CollectionItemsDialog extends BtrixElement {
  static styles = css`
    btrix-dialog {
      --width: var(--btrix-screen-lg);
      --body-spacing: 0;
    }

    .dialogContent {
      /**
       * Fill height of viewport
       * FIXME dynamically calculate height of dialog controls?
       */
      min-height: calc(100vh - 8.6rem);
    }
  `;

  @property({ type: Boolean })
  isCrawler?: boolean;

  @property({ type: String })
  collectionId!: string;

  @property({ type: String })
  collectionName = "";

  @property({ type: Boolean })
  open = false;

  @state()
  private showConfirmation = false;

  @state()
  private isSubmitting = false;

  @state()
  private activeTab: Tab = TABS[0];

  @state()
  private crawls?: APIPaginatedList<Crawl>;

  @state()
  private uploads?: APIPaginatedList<Upload>;

  @state()
  private workflows?: APIPaginatedList<Workflow>;

  @state()
  showOnlyInCollection = false;

  @state()
  showOnlyMine = false;

  @state()
  sortCrawlsBy: SortBy = {
    field: "finished",
    direction: -1,
  };

  @state()
  sortUploadsBy: SortBy = {
    field: "finished",
    direction: -1,
  };

  @state()
  filterCrawlsBy: FilterBy = {};

  @state()
  filterUploadsBy: FilterBy = {};

  @state()
  private crawlSearchValues?: SearchValues;

  @state()
  private uploadSearchValues?: SearchValues;

  @state()
  private isReady = false;

  /**
   * Selection state for individual archived items by ID
   */
  @state()
  private selectedItems = new Set<string>();

  /**
   * Deselected items when workflow is in "select all" mode
   * These are items that are explicitly unchecked when the workflow is fully selected
   */
  @state()
  private deselectedItems = new Set<string>();

  /**
   * Selection state for workflows
   */
  @state()
  private workflowSelection = new Map<
    string,
    {
      checked: boolean | "indeterminate";
      selectionCount: number;
      allSelected?: boolean; // true when workflow is fully selected (select all mode)
    }
  >();

  @state()
  private workflowCrawls = new Map<
    string,
    {
      selectedCrawls: APIPaginatedList<Crawl> | null;
      paginatedCrawls: APIPaginatedList<Crawl> | null;
    }
  >();

  @query("btrix-dialog")
  private readonly dialog!: Dialog;

  /**
   * Workflow batch operations to apply on save
   */
  private batchWorkflows = new Map<
    string,
    {
      operation: "add" | "remove";
      omitCrawls: Set<string>;
    }
  >();

  /**
   * Map crawl IDs to workflow IDs to look up
   */
  private readonly crawlToWorkflow = new Map<string, string>();

  /**
   * Store previously saved selection to compare
   */
  private savedSelectedItems: CollectionItemsDialog["selectedItems"] =
    new Set();
  private savedWorkflowSelection: CollectionItemsDialog["workflowSelection"] =
    new Map();
  private savedDeselectedItems: CollectionItemsDialog["deselectedItems"] =
    new Set();

  private readonly tabLabels: Record<Tab, { icon: string; label: string }> = {
    crawl: {
      icon: "gear-wide-connected",
      label: msg("Crawled Items"),
    },
    upload: {
      icon: "upload",
      label: msg("Uploaded Items"),
    },
  };

  private readonly dependenciesTask = new Task(this, {
    task: async (_args, { signal }) => {
      const { removeItems, removeWorkflows } = this.difference;

      this.showConfirmation = false;

      if (!removeItems.size && !removeWorkflows.size) return;

      const requests: Promise<APIPaginatedList<ArchivedItem>>[] = [];

      if (removeItems.size) {
        const query = queryString.stringify({
          ids: [...removeItems],
          collectionId: this.collectionId,
          hasRequiredByCrawls: true,
        });

        requests.push(
          this.api.fetch<APIPaginatedList<ArchivedItem>>(
            `/orgs/${this.orgId}/all-crawls?${query}`,
            { signal },
          ),
        );
      }

      if (removeWorkflows.size) {
        removeWorkflows.forEach((id) => {
          const query = queryString.stringify({
            cid: id,
            collectionId: this.collectionId,
            hasRequiredByCrawls: true,
          });

          requests.push(
            this.api.fetch<APIPaginatedList<ArchivedItem>>(
              `/orgs/${this.orgId}/all-crawls?${query}`,
              { signal },
            ),
          );
        });
      }

      const results = await Promise.all(requests);
      const deps = new Set<string>();

      results.forEach(({ items, total }) => {
        if (items.length > total) {
          console.warn("some dependencies hidden");
        }

        items.forEach(({ id }) => deps.add(id));
      });

      return deps;
    },
    args: () => [this.deselectedItems, this.workflowSelection] as const,
  });

  protected willUpdate(changedProperties: PropertyValues<this>): void {
    if (!this.open) {
      // Don't perform any updates if dialog isn't open
      return;
    }
    if (changedProperties.has("open")) {
      void this.initSelection();
    } else if (
      changedProperties.has("showOnlyMine") ||
      changedProperties.has("showOnlyInCollection")
    ) {
      if (this.showOnlyInCollection) {
        void this.fetchCrawls({ page: 1 });
      } else {
        void this.fetchWorkflows({ page: 1 });
      }

      void this.fetchUploads({ page: 1 });
    } else {
      if (changedProperties.has("sortCrawlsBy")) {
        if (this.showOnlyInCollection) {
          void this.fetchCrawls({ page: 1 });
        } else {
          void this.fetchWorkflows({ page: 1 });
        }
      } else if (changedProperties.has("filterCrawlsBy")) {
        if (this.showOnlyInCollection) {
          void this.fetchCrawls({ page: 1 });
        } else {
          void this.fetchWorkflows({ page: 1 });
        }
      }

      if (changedProperties.has("sortUploadsBy")) {
        void this.fetchUploads({ page: 1 });
      } else if (changedProperties.has("filterUploadsBy")) {
        void this.fetchUploads({ page: 1 });
      }
    }
  }

  render() {
    return html` <btrix-dialog
      ?open=${this.open}
      class="${dialogClassesForHeader} [--body-spacing:0] [--width:calc(var(--btrix-page-width)-3.5rem)]"
      @sl-show=${() => (this.isReady = true)}
      @sl-after-hide=${() => this.reset()}
    >
      ${dialogLabel({
        title: msg("Configure Items"),
        subtitle: this.collectionName,
      })}
      <div class="dialogContent flex flex-col">
        ${when(this.isReady, this.renderContent)}
      </div>
      <div slot="footer" class="flex items-center justify-end gap-3">
        ${this.renderSave()}
      </div>
    </btrix-dialog>`;
  }

  private readonly renderContent = () => {
    return html`
      <div class="flex flex-wrap items-center justify-between">
        <div class="flex gap-3 px-4 py-3" role="tablist">
          ${TABS.map(this.renderTab)}
        </div>
        <div class="flex gap-3 px-4 py-3">
          ${this.renderCollectionToggle()} ${this.renderMineToggle()}
        </div>
      </div>
      <div
        id="tabPanel-crawls"
        class=${clsx(
          tw`flex-1 overflow-hidden`,
          this.activeTab === "crawl" && tw`flex flex-col`,
        )}
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-crawls"
        ?hidden=${this.activeTab !== "crawl"}
      >
        ${this.renderCrawls()}
      </div>

      <div
        id="tabPanel-uploads"
        class=${clsx(
          tw`flex-1`,
          this.activeTab === "upload" && tw`flex flex-col`,
        )}
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-uploads"
        ?hidden=${this.activeTab !== "upload"}
      >
        ${this.renderUploads()}
      </div>
    `;
  };

  private readonly renderTab = (tab: Tab) => {
    const isSelected = tab === this.activeTab;
    const { icon, label } = this.tabLabels[tab];

    return html`
      <btrix-navigation-button
        @click=${() => (this.activeTab = tab)}
        .active=${isSelected}
        size="small"
        aria-selected="${isSelected}"
        role="tab"
        aria-controls="tabPanel-${tab}"
        id="tab-${tab}"
        tabindex="-1"
      >
        <sl-icon name=${icon}></sl-icon>
        <span>${label}</span>
      </btrix-navigation-button>
    `;
  };

  private readonly renderCrawls = () => {
    return html`
      <header class="sticky top-0 z-20 bg-white">
        <div class="border-y bg-neutral-50 p-3">
          <btrix-item-list-controls
            .searchKeys=${searchKeys}
            .searchValues=${this.crawlSearchValues}
            .sortOptions=${crawlSortOptions}
            .sortBy=${this.sortCrawlsBy}
            @btrix-filter-change=${(
              e: CustomEvent<FilterChangeEventDetail>,
            ) => {
              this.filterCrawlsBy = e.detail;
            }}
            @btrix-sort-change=${(e: CustomEvent<SortChangeEventDetail>) => {
              this.sortCrawlsBy = {
                ...this.sortCrawlsBy,
                ...e.detail,
              };
            }}
          ></btrix-item-list-controls>
        </div>
        ${when(
          !this.showOnlyInCollection,
          () =>
            html`<btrix-section-heading>
              <h3 class="px-3">${msg("By Workflow")}</h3>
            </btrix-section-heading>`,
        )}
      </header>
      ${cache(
        this.showOnlyInCollection
          ? this.renderCollectionCrawls()
          : this.renderOrgWorkflows(),
      )}
    `;
  };

  private readonly renderUploads = () => {
    if (!this.uploads) {
      return this.renderLoading();
    }

    return html`
      <header class="sticky top-0 z-20 bg-white">
        <div class="border-y bg-neutral-50 p-3">
          <btrix-item-list-controls
            .searchKeys=${searchKeys}
            .searchValues=${this.uploadSearchValues}
            .sortOptions=${uploadSortOptions}
            .sortBy=${this.sortUploadsBy}
            @btrix-filter-change=${(
              e: CustomEvent<FilterChangeEventDetail>,
            ) => {
              this.filterUploadsBy = e.detail;
            }}
            @btrix-sort-change=${(e: CustomEvent<SortChangeEventDetail>) => {
              this.sortUploadsBy = {
                ...this.sortUploadsBy,
                ...e.detail,
              };
            }}
          ></btrix-item-list-controls>
        </div>
      </header>
      <section class="flex-1 overflow-hidden px-3 pb-3 pt-2">
        <btrix-archived-item-list listType="upload">
          <btrix-table-header-cell slot="checkboxCell" class="pr-0">
            <span class="sr-only">${msg("In Collection?")}</span>
          </btrix-table-header-cell>
          ${repeat(this.uploads.items, ({ id }) => id, this.renderArchivedItem)}
        </btrix-archived-item-list>
        ${when(
          !this.uploads.total,
          () =>
            html`<p class="p-5 text-center text-neutral-500">
              ${msg("No matching uploads found.")}
            </p>`,
        )}
      </section>
      <footer class="flex justify-center pb-3">
        ${when(
          this.uploads.total > this.uploads.pageSize,
          () => html`
            <btrix-pagination
              name="uploadsPage"
              page=${this.uploads!.page}
              size=${this.uploads!.pageSize}
              totalCount=${this.uploads!.total}
              @page-change=${(e: PageChangeEvent) => {
                void this.fetchUploads({
                  page: e.detail.page,
                });
              }}
            >
            </btrix-pagination>
          `,
        )}
      </footer>
    `;
  };

  private readonly renderCollectionCrawls = () => {
    if (!this.crawls) {
      return this.renderLoading();
    }

    return html`
      <section class="flex-1 px-3 pb-3 pt-2">
        <btrix-archived-item-list>
          <btrix-table-header-cell slot="checkboxCell" class="pr-0">
            <span class="sr-only">${msg("In Collection?")}</span>
          </btrix-table-header-cell>
          ${repeat(this.crawls.items, ({ id }) => id, this.renderArchivedItem)}
        </btrix-archived-item-list>

        ${when(
          !this.crawls.total,
          () =>
            html`<p class="p-5 text-center text-neutral-500">
              ${msg("No matching crawls found.")}
            </p>`,
        )}
      </section>

      <footer class="flex justify-center pb-3">
        ${when(
          this.crawls.total > this.crawls.pageSize,
          () => html`
            <btrix-pagination
              name="crawlsPage"
              page=${this.crawls!.page}
              size=${this.crawls!.pageSize}
              totalCount=${this.crawls!.total}
              @page-change=${(e: PageChangeEvent) => {
                void this.fetchCrawls({
                  page: e.detail.page,
                });
              }}
            >
            </btrix-pagination>
          `,
        )}
      </footer>
    `;
  };

  private readonly renderOrgWorkflows = () => {
    if (!this.workflows) {
      return this.renderLoading();
    }

    if (!this.workflows.total) {
      return emptyMessage({
        message: msg("Your org doesn’t have any crawl workflows yet."),
        detail: this.isCrawler
          ? msg(
              "Set up a crawl workflow to automate adding crawls to this collection.",
            )
          : undefined,
        actions: this.isCrawler
          ? html`<sl-button
              size="small"
              ?disabled=${!this.collectionId}
              @click=${this.newWorkflow}
            >
              <sl-icon name="plus-lg" slot="prefix"></sl-icon>
              ${msg("Create New Workflow")}
            </sl-button>`
          : undefined,
      });
    }

    return html`<section class="flex-1 p-3">
        <btrix-collection-workflow-list
          collectionId=${this.collectionId}
          .workflows=${this.workflows.items}
          .selectedItems=${this.selectedItems}
          .deselectedItems=${this.deselectedItems}
          .workflowSelection=${this.workflowSelection}
          .workflowCrawls=${this.workflowCrawls}
          @btrix-crawls-page-change=${async (
            e: CustomEvent<CrawlsPageChangeDetail>,
          ) => {
            const { workflowId, page } = e.detail;

            const workflowCrawls = this.workflowCrawls.get(workflowId);
            const workflowSelection = this.workflowSelection.get(workflowId);
            if (!workflowCrawls || !workflowSelection) {
              console.debug("no workflowCrawls or workflowSelection");
              return;
            }

            const { paginatedCrawls, selectedCrawls } = workflowCrawls;
            const nextPaginatedCrawls = await this.getCrawls({
              pageSize:
                workflowCrawls.paginatedCrawls?.pageSize || DEFAULT_PAGE_SIZE,
              cid: workflowId,
              page,
            });

            nextPaginatedCrawls.items.forEach(({ id, cid }) => {
              this.crawlToWorkflow.set(id, cid);
            });

            // Update selection if totals have changed
            if (
              paginatedCrawls &&
              selectedCrawls &&
              nextPaginatedCrawls.total !== paginatedCrawls.total
            ) {
              this.workflowSelection.set(workflowId, {
                ...workflowSelection,
                checked:
                  nextPaginatedCrawls.total && selectedCrawls.total
                    ? selectedCrawls.total === nextPaginatedCrawls.total
                      ? true
                      : "indeterminate"
                    : false,
              });
            }

            this.workflowCrawls.set(workflowId, {
              selectedCrawls: workflowCrawls.selectedCrawls,
              paginatedCrawls: nextPaginatedCrawls,
            });
            this.workflowCrawls = new Map(this.workflowCrawls);
          }}
          @btrix-selection-change=${(e: CustomEvent<SelectionChangeDetail>) => {
            const { workflowSelection } = e.detail;

            for (const [workflowId, selection] of workflowSelection) {
              const savedSelection =
                this.savedWorkflowSelection.get(workflowId);
              const currentSelection = this.workflowSelection.get(workflowId);
              const wasAllSelected = currentSelection?.allSelected ?? false;

              if (selection.checked === true) {
                // Workflow is now fully selected (select all mode)
                const batchWorkflow = this.batchWorkflows.get(workflowId);

                if (savedSelection?.checked === true) {
                  // Workflow was originally fully selected
                  if (batchWorkflow?.operation === "remove") {
                    // Was deselected (batch remove), now re-selected - back to original
                    this.batchWorkflows.delete(workflowId);
                  } else if (!wasAllSelected) {
                    // Was individually selected, now select all - switch to allSelected mode
                    this.batchWorkflows.set(workflowId, {
                      operation: "add",
                      omitCrawls: new Set(),
                    });
                  }
                  // If wasAllSelected and no batchWorkflow, we're already in original state
                } else {
                  // Was not originally selected, now select all
                  this.batchWorkflows.set(workflowId, {
                    operation: "add",
                    omitCrawls: new Set(),
                  });
                }

                // Clear any deselected items for this workflow since we're in select all mode
                this.deselectedItems.forEach((id) => {
                  if (this.crawlToWorkflow.get(id) === workflowId) {
                    this.deselectedItems.delete(id);
                  }
                });

                // Update workflow selection with allSelected flag
                this.workflowSelection.set(workflowId, {
                  checked: true,
                  selectionCount: selection.selectionCount,
                  allSelected: true,
                });
              } else if (selection.checked === false) {
                // Workflow is now fully deselected
                if (wasAllSelected || savedSelection?.checked) {
                  // Was in select all mode or fully selected, now deselect all
                  this.batchWorkflows.set(workflowId, {
                    operation: "remove",
                    omitCrawls: new Set(),
                  });
                } else {
                  // Was not fully selected, now fully deselected
                  // Remove from batchWorkflows since we're back to empty state
                  this.batchWorkflows.delete(workflowId);
                }

                // Clear any deselected items for this workflow
                this.deselectedItems.forEach((id) => {
                  if (this.crawlToWorkflow.get(id) === workflowId) {
                    this.deselectedItems.delete(id);
                  }
                });

                // Remove all selected items for this workflow
                this.selectedItems.forEach((id) => {
                  if (this.crawlToWorkflow.get(id) === workflowId) {
                    this.selectedItems.delete(id);
                  }
                });

                this.workflowSelection.set(workflowId, {
                  checked: false,
                  selectionCount: 0,
                  allSelected: false,
                });
              } else {
                // Indeterminate state - some items selected, some not
                // Handle individual crawl additions/removals
                const addCrawls = selection.addCrawls || new Set<string>();
                const removeCrawls =
                  selection.removeCrawls || new Set<string>();

                if (wasAllSelected) {
                  // Was in select all mode, now individual selection
                  // Track deselected items (exceptions to select all)
                  removeCrawls.forEach((id) => {
                    this.deselectedItems.add(id);
                  });
                  addCrawls.forEach((id) => {
                    this.deselectedItems.delete(id);
                  });

                  const batchWorkflow = this.batchWorkflows.get(workflowId);
                  if (batchWorkflow) {
                    this.batchWorkflows.set(workflowId, {
                      operation: batchWorkflow.operation,
                      omitCrawls: batchWorkflow.omitCrawls
                        .union(removeCrawls)
                        .difference(addCrawls),
                    });
                  }

                  // Check if we're back to fully selected (no deselected items)
                  const hasDeselectedInWorkflow = Array.from(
                    this.deselectedItems,
                  ).some((id) => this.crawlToWorkflow.get(id) === workflowId);

                  if (!hasDeselectedInWorkflow) {
                    // Back to fully selected
                    this.workflowSelection.set(workflowId, {
                      checked: true,
                      selectionCount: selection.selectionCount,
                      allSelected: true,
                    });
                  } else {
                    this.workflowSelection.set(workflowId, {
                      checked: "indeterminate",
                      selectionCount: selection.selectionCount,
                      allSelected: true, // Still in allSelected mode, just with exceptions
                    });
                  }
                } else {
                  // Normal individual selection mode
                  this.selectedItems = this.selectedItems
                    .difference(removeCrawls)
                    .union(addCrawls);

                  // Track deselected items (for workflows originally selected)
                  removeCrawls.forEach((id) => {
                    this.deselectedItems.add(id);
                  });
                  addCrawls.forEach((id) => {
                    this.deselectedItems.delete(id);
                  });

                  const batchWorkflow = this.batchWorkflows.get(workflowId);

                  if (batchWorkflow) {
                    this.batchWorkflows.set(workflowId, {
                      operation: batchWorkflow.operation,
                      omitCrawls:
                        batchWorkflow.operation === "add"
                          ? batchWorkflow.omitCrawls
                              .difference(addCrawls)
                              .union(removeCrawls)
                          : batchWorkflow.omitCrawls
                              .difference(removeCrawls)
                              .union(addCrawls),
                    });
                  } else if (savedSelection?.checked === true) {
                    // Workflow was originally fully selected, now partially deselected
                    // Create a batch remove entry
                    this.batchWorkflows.set(workflowId, {
                      operation: "remove",
                      omitCrawls: new Set(),
                    });
                  }

                  this.workflowSelection.set(workflowId, {
                    checked: "indeterminate",
                    selectionCount: selection.selectionCount,
                    allSelected: false,
                  });
                }
              }
            }

            this.workflowSelection = new Map(this.workflowSelection);
            this.selectedItems = new Set(this.selectedItems);
            this.deselectedItems = new Set(this.deselectedItems);
          }}
        >
        </btrix-collection-workflow-list>
      </section>
      <footer class="flex justify-center pb-3">
        ${when(
          this.workflows.total > this.workflows.pageSize,
          () => html`
            <btrix-pagination
              name="workflowsPage"
              page=${this.workflows!.page}
              size=${this.workflows!.pageSize}
              totalCount=${this.workflows!.total}
              @page-change=${(e: PageChangeEvent) => {
                void this.fetchWorkflows({
                  page: e.detail.page,
                });
              }}
            >
            </btrix-pagination>
          `,
        )}
      </footer> `;
  };

  private renderCollectionToggle() {
    return html`
      <sl-switch
        size="small"
        ?checked=${this.showOnlyInCollection}
        @sl-change=${() =>
          (this.showOnlyInCollection = !this.showOnlyInCollection)}
      >
        ${msg("Only items in collection")}
      </sl-switch>
    `;
  }

  private renderMineToggle() {
    return html`
      <sl-switch
        size="small"
        ?checked=${this.showOnlyMine}
        @sl-change=${() => (this.showOnlyMine = !this.showOnlyMine)}
      >
        ${msg("Only mine")}
      </sl-switch>
    `;
  }

  renderArchivedItem = (item: ArchivedItem) => {
    const isInCollection = item.collectionIds.includes(this.collectionId);
    const workflowSelection = isCrawl(item)
      ? this.workflowSelection.get(item.cid)
      : undefined;

    // Determine if item is selected:
    // - If workflow is in allSelected mode: selected unless in deselectedItems
    // - Otherwise: selected if in selectedItems or was originally in collection
    const isSelected = workflowSelection?.allSelected
      ? !this.deselectedItems.has(item.id)
      : workflowSelection?.checked === false
        ? false
        : this.selectedItems.has(item.id) || isInCollection;

    return html`
      <btrix-archived-item-list-item
        .item=${item}
        checkbox
        showStatus
        ?checked=${isSelected}
        @btrix-change=${(e: ArchivedItemCheckedEvent) => {
          const { checked } = e.detail.value;

          if (isCrawl(item)) {
            const workflowSel = this.workflowSelection.get(item.cid);
            const workflowCrawls = this.workflowCrawls.get(item.cid);

            if (workflowSel && workflowCrawls) {
              if (workflowSel.allSelected) {
                // In select all mode - track deselected items
                if (checked) {
                  this.deselectedItems.delete(item.id);
                } else {
                  this.deselectedItems.add(item.id);
                }

                // Update selection count and checked state
                const deselectedCount = Array.from(this.deselectedItems).filter(
                  (id) => this.crawlToWorkflow.get(id) === item.cid,
                ).length;
                const selectionCount =
                  (workflowCrawls.paginatedCrawls?.total || 0) -
                  deselectedCount;

                this.workflowSelection.set(item.cid, {
                  ...workflowSel,
                  checked:
                    deselectedCount === 0
                      ? true
                      : selectionCount > 0
                        ? "indeterminate"
                        : false,
                  selectionCount,
                });

                this.deselectedItems = new Set(this.deselectedItems);
              } else {
                // Normal individual selection mode
                if (checked) {
                  this.selectedItems.add(item.id);
                } else {
                  this.selectedItems.delete(item.id);
                }

                const selectionCount = checked
                  ? workflowSel.selectionCount + 1
                  : workflowSel.selectionCount - 1;
                this.workflowSelection.set(item.cid, {
                  ...workflowSel,
                  checked: selectionCount
                    ? selectionCount === workflowCrawls.paginatedCrawls?.total
                      ? true
                      : "indeterminate"
                    : false,
                  selectionCount,
                });

                this.selectedItems = new Set(this.selectedItems);
              }

              this.workflowSelection = new Map(this.workflowSelection);
            } else {
              console.debug("no workflowSelection or workflowCrawls");
            }
          } else {
            // Upload handling (no workflow)
            if (checked) {
              this.selectedItems.add(item.id);
            } else {
              this.selectedItems.delete(item.id);
            }
            this.selectedItems = new Set(this.selectedItems);
          }
        }}
      >
      </btrix-archived-item-list-item>
    `;
  };

  private readonly renderSave = () => {
    const { addCount, removeCount } = this.difference;

    const hasChange = addCount || removeCount;
    let selectionMessage = "";

    if (hasChange) {
      const messages: string[] = [];
      if (addCount) {
        const number_of_items = this.localize.number(addCount);
        const plural_of_items = pluralOf("items", addCount);

        messages.push(msg(str`Adding ${number_of_items} ${plural_of_items}`));
      }
      if (removeCount) {
        const number_of_items = this.localize.number(removeCount);
        const plural_of_items = pluralOf("items", removeCount);

        messages.push(msg(str`Removing ${number_of_items} ${plural_of_items}`));
      }

      selectionMessage = messages.join(" / ");
    }

    const confirmationContent = () => {
      const count = this.dependenciesTask.value?.size;

      if (!count) return;

      const number_of_dependencies = this.localize.number(count);
      const plural_of_dependencies = pluralOf("dependencies", count);

      return html`<p class="font-semibold">
          ${msg(
            str`Are you sure you want to remove ${number_of_dependencies} ${plural_of_dependencies}?`,
          )}
        </p>
        <p class="mt-2">
          ${msg(
            "Removing this item may result in incomplete replay and downloads until dependent URLs are crawled again.",
          )}
        </p> `;
    };

    return html`
      ${hasChange
        ? html`<sl-button
            class="mr-auto"
            size="small"
            @click=${() => this.close()}
            >${msg("Cancel")}</sl-button
          >`
        : nothing}

      <div class="inline-flex items-center gap-1.5 text-warning">
        <span>${selectionMessage}</span>
        ${this.renderDependencyWarning()}
      </div>

      ${this.showConfirmation
        ? html`<sl-button
            size="small"
            @click=${() => (this.showConfirmation = false)}
          >
            ${msg("Edit Selection")}
          </sl-button>`
        : nothing}

      <btrix-popover
        ?open=${this.showConfirmation}
        trigger="manual"
        placement="top-end"
        hoist
        @sl-show=${stopProp}
        @sl-after-show=${stopProp}
        @sl-hide=${stopProp}
        @sl-after-hide=${stopProp}
      >
        <div slot="content" @click=${() => (this.showConfirmation = false)}>
          ${confirmationContent()}
        </div>

        <sl-button
          variant=${hasChange ? "primary" : "default"}
          size="small"
          ?disabled=${this.isSubmitting}
          ?loading=${this.isSubmitting}
          @click=${hasChange
            ? () =>
                this.showConfirmation ? void this.save() : void this.trySave()
            : () => this.close()}
        >
          ${this.showConfirmation
            ? html`<sl-icon slot="prefix" name="check2-all"></sl-icon>`
            : nothing}
          ${hasChange ? msg("Save Selection") : msg("Done")}
        </sl-button>
      </btrix-popover>
    `;
  };

  private renderDependencyWarning() {
    const warning = (deps: Set<string>) => {
      const count = deps.size;
      const number_of_dependencies = this.localize.number(count);
      const plural_of_dependencies = pluralOf("dependencies", count);

      return html`<btrix-popover placement="top-end" hoist>
      <div slot="content">
        ${msg(str`${number_of_dependencies} ${plural_of_dependencies} will be removed`)}
      </div>
      <sl-icon class="text-base" name="exclamation-diamond" label=${msg("Warning")}></sl-icon></sl-icon>
    </btrix-popover>`;
    };

    return this.dependenciesTask.render({
      complete: (deps) => (deps?.size ? warning(deps) : nothing),
    });
  }

  private readonly renderLoading = () => html`
    <div class="my-24 flex w-full items-center justify-center text-3xl">
      <sl-spinner></sl-spinner>
    </div>
  `;

  private close() {
    void this.dialog.hide();
  }

  private reset() {
    this.isReady = false;
    // Reset selection and filters
    this.showConfirmation = false;
    this.activeTab = TABS[0];
    this.crawls = undefined;
    this.workflows = undefined;
    this.uploads = undefined;
    this.showOnlyInCollection = false;
    this.showOnlyMine = false;
    this.sortCrawlsBy = {
      field: "finished",
      direction: -1,
    };
    this.sortUploadsBy = {
      field: "finished",
      direction: -1,
    };
    this.filterCrawlsBy = {};
    this.filterUploadsBy = {};
    this.selectedItems = new Set();
    this.savedSelectedItems = new Set();
    this.deselectedItems = new Set();
    this.savedDeselectedItems = new Set();
    this.workflowSelection = new Map();
    this.savedWorkflowSelection = new Map();
    this.batchWorkflows = new Map();

    this.dependenciesTask.abort();
  }

  private readonly newWorkflow = async () => {
    await this.dialog.hide();

    this.navigate.to(
      `${this.navigate.orgBasePath}/${OrgTab.Workflows}/new#${"collections" satisfies SectionsEnum}`,
      settingsForDuplicate({
        workflow: {
          autoAddCollections: [this.collectionId],
        },
      }),
    );

    const collection_name = html`<strong class="font-semibold"
      >${this.collectionName}</strong
    >`;

    this.notify.toast({
      message: msg(
        html`New workflow will auto-add items to ${collection_name}.`,
      ),
      variant: "success",
      icon: "check2-circle",
      id: "workflow-copied-status",
      duration: 8000,
    });

    track(AnalyticsTrackEvent.ClickCreateNew, {
      feature_name: FeatureName["workflow"],
    });
  };

  private get difference() {
    // Map component state to generic selection state
    const containers = new Map<
      string,
      {
        id: string;
        itemCount: number;
        originalSelectedCount: number;
        wasFullySelected: boolean;
      }
    >();
    for (const [workflowId, workflowCrawls] of this.workflowCrawls) {
      const savedSelection = this.savedWorkflowSelection.get(workflowId);
      containers.set(workflowId, {
        id: workflowId,
        itemCount: workflowCrawls.paginatedCrawls?.total ?? 0,
        originalSelectedCount: savedSelection?.selectionCount ?? 0,
        wasFullySelected: savedSelection?.checked === true,
      });
    }

    // Map batchWorkflows to generic batchOps
    const batchOps = new Map<
      string,
      | { kind: "include"; excludedItems: Set<string> }
      | { kind: "exclude"; includedItems: Set<string> }
    >();
    for (const [workflowId, batch] of this.batchWorkflows) {
      if (batch.operation === "add") {
        const op: { kind: "include"; excludedItems: Set<string> } = {
          kind: "include",
          excludedItems: batch.omitCrawls,
        };
        batchOps.set(workflowId, op);
      } else {
        const op: { kind: "exclude"; includedItems: Set<string> } = {
          kind: "exclude",
          includedItems: batch.omitCrawls,
        };
        batchOps.set(workflowId, op);
      }
    }

    const delta = computeSelectionDelta({
      containers,
      itemToContainer: this.crawlToWorkflow,
      originalSelectedItems: this.savedSelectedItems,
      batchOps,
      selectedItems: this.selectedItems,
      deselectedItems: this.deselectedItems,
    });

    return {
      addCount: delta.additions,
      removeCount: delta.removals,
      addItems: delta.addedItems,
      removeItems: delta.removedItems,
      addWorkflows: delta.includedContainers,
      removeWorkflows: delta.excludedContainers,
    };
  }

  private async trySave() {
    const deps = await this.dependenciesTask.taskComplete;

    if (deps?.size) {
      this.showConfirmation = true;
      return;
    }

    await this.save();
  }

  private async save() {
    await this.updateComplete;

    this.isSubmitting = true;

    try {
      const diff = this.difference;

      const workflowRequests = [];
      const itemRequests = [];

      // Build set of deselected items to explicitly remove when batch adding workflows
      const deselectedFromAddedWorkflows = new Set<string>();
      for (const itemId of this.deselectedItems) {
        const workflowId = this.crawlToWorkflow.get(itemId);
        if (workflowId && diff.addWorkflows.has(workflowId)) {
          deselectedFromAddedWorkflows.add(itemId);
        }
      }

      if (diff.addWorkflows.size) {
        workflowRequests.push(
          this.api.fetch(
            `/orgs/${this.orgId}/collections/${this.collectionId}/add`,
            {
              method: "POST",
              body: JSON.stringify({
                crawlconfigIds: [...diff.addWorkflows],
              }),
            },
          ),
        );
      }
      if (diff.removeWorkflows.size) {
        workflowRequests.push(
          this.api.fetch(
            `/orgs/${this.orgId}/collections/${this.collectionId}/remove`,
            {
              method: "POST",
              body: JSON.stringify({
                crawlconfigIds: [...diff.removeWorkflows],
              }),
            },
          ),
        );
      }

      await Promise.all(workflowRequests);

      // Calculate items to add (exclude items from workflows being batch added)
      const addItems = Array.from(diff.addItems).filter((itemId) => {
        const workflowId = this.crawlToWorkflow.get(itemId);
        if (workflowId) return !diff.addWorkflows.has(workflowId);
        return true;
      });

      // Calculate items to remove:
      // 1. Items explicitly deselected
      // 2. Items from workflows being batch removed
      // 3. Items explicitly removed from non-batch workflows
      const removeItems = Array.from(
        diff.removeItems.union(deselectedFromAddedWorkflows),
      ).filter((itemId) => {
        const workflowId = this.crawlToWorkflow.get(itemId);
        if (workflowId) return !diff.removeWorkflows.has(workflowId);
        return true;
      });

      if (addItems.length) {
        itemRequests.push(
          this.api.fetch(
            `/orgs/${this.orgId}/collections/${this.collectionId}/add`,
            {
              method: "POST",
              body: JSON.stringify({
                crawlIds: addItems,
              }),
            },
          ),
        );
      }
      if (removeItems.length) {
        itemRequests.push(
          this.api.fetch(
            `/orgs/${this.orgId}/collections/${this.collectionId}/remove`,
            {
              method: "POST",
              body: JSON.stringify({
                crawlIds: removeItems,
              }),
            },
          ),
        );
      }

      await Promise.all(itemRequests);

      this.close();
      this.dispatchEvent(new CustomEvent("btrix-collection-saved"));
      this.notify.toast({
        message: msg(str`Archived item selection updated.`),
        variant: "success",
        icon: "check2-circle",
        id: "archived-item-selection-status",
      });
    } catch (e) {
      this.notify.toast({
        message: isApiError(e)
          ? e.message
          : msg("Sorry, couldn't save archived item selection at this time."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "archived-item-selection-status",
      });
    }

    this.isSubmitting = false;
  }

  private async initSelection() {
    this.workflowCrawls = new Map();
    this.workflowSelection = new Map();
    this.savedWorkflowSelection = new Map();
    this.selectedItems.clear();
    this.savedSelectedItems.clear();
    this.deselectedItems.clear();
    this.savedDeselectedItems.clear();

    await this.fetchWorkflows({
      page: parsePage(
        new URLSearchParams(location.search).get("workflowsPage"),
      ),
      pageSize: DEFAULT_PAGE_SIZE,
    });

    if (
      this.workflows &&
      !this.workflows.total &&
      this.org?.bytesStoredUploads
    ) {
      this.activeTab = "upload";
    }

    void this.fetchCrawls({
      page: parsePage(new URLSearchParams(location.search).get("crawlsPage")),
      pageSize: DEFAULT_PAGE_SIZE,
    });
    void this.fetchUploads({
      page: parsePage(new URLSearchParams(location.search).get("crawlsPage")),
      pageSize: DEFAULT_PAGE_SIZE,
    });
    void this.fetchSearchValues();

    // FIXME Better handling of collections with more than 1,000 uploads
    const { items } = await this.getUploads({
      pageSize: COLLECTION_ITEMS_MAX,
      collectionId: this.collectionId,
    });

    items.forEach(({ id }) => this.selectedItems.add(id));

    this.savedSelectedItems = new Set(this.selectedItems);
    this.selectedItems = new Set(this.selectedItems);
    this.savedDeselectedItems = new Set(this.deselectedItems);
  }

  private async fetchCrawls(pageParams: APIPaginationQuery = {}) {
    const userId = this.userInfo!.id;

    try {
      this.crawls = await this.getCrawls({
        userid: this.showOnlyMine ? userId : undefined,
        collectionId: this.collectionId,
        sortBy: this.sortCrawlsBy.field,
        sortDirection: this.sortCrawlsBy.direction,
        page: this.crawls?.page ?? 1,
        pageSize: this.crawls?.pageSize ?? DEFAULT_PAGE_SIZE,
        ...pageParams,
        ...this.filterCrawlsBy,
      });
    } catch (e: unknown) {
      console.debug(e);
    }
  }

  private async fetchWorkflows(pageParams: APIPaginationQuery = {}) {
    const userId = this.userInfo!.id;

    try {
      const workflows = await this.getWorkflows({
        userid: this.showOnlyMine ? userId : undefined,
        sortBy:
          // NOTE "finished" field doesn't exist in crawlconfigs,
          // `lastRun` is used instead
          this.sortCrawlsBy.field === "finished"
            ? "lastRun"
            : this.sortCrawlsBy.field,
        sortDirection: this.sortCrawlsBy.direction,
        page: this.workflows?.page ?? 1,
        pageSize: this.workflows?.pageSize ?? DEFAULT_PAGE_SIZE,
        ...pageParams,
        ...this.filterCrawlsBy,
      });

      await Promise.all(
        workflows.items.map(async (workflow) => {
          if (this.workflowCrawls.has(workflow.id)) return;

          // FIXME Better handling of collections with more than 1,000
          // crawls per workflow
          const selectedCrawls = workflow.crawlSuccessfulCount
            ? await this.getCrawls({
                pageSize: COLLECTION_ITEMS_MAX,
                cid: workflow.id,
                collectionId: this.collectionId,
              })
            : null;
          const paginatedCrawls = workflow.crawlSuccessfulCount
            ? await this.getCrawls({
                pageSize: DEFAULT_PAGE_SIZE,
                cid: workflow.id,
              })
            : null;

          const selection: {
            checked: boolean | "indeterminate";
            selectionCount: number;
            allSelected?: boolean;
          } = {
            checked: false,
            selectionCount: selectedCrawls?.total || 0,
            allSelected: false,
          };

          if (paginatedCrawls?.total && selectedCrawls?.total) {
            if (selectedCrawls.total === paginatedCrawls.total) {
              selection.checked = true;
              selection.allSelected = true;
            } else {
              selection.checked = "indeterminate";
            }
          }

          selectedCrawls?.items.forEach(({ id, cid }) => {
            this.crawlToWorkflow.set(id, cid);
            this.selectedItems.add(id);
            this.savedSelectedItems.add(id);
          });

          paginatedCrawls?.items.forEach(({ id, cid }) => {
            this.crawlToWorkflow.set(id, cid);
          });

          this.workflowSelection.set(workflow.id, selection);
          this.savedWorkflowSelection.set(workflow.id, selection);
          this.workflowCrawls.set(workflow.id, {
            selectedCrawls,
            paginatedCrawls,
          });
        }),
      );

      this.workflows = workflows;
      this.workflowCrawls = new Map(this.workflowCrawls);
      this.selectedItems = new Set(this.selectedItems);
    } catch (e: unknown) {
      console.debug(e);
    }
  }

  private async fetchUploads(pageParams: APIPaginationQuery = {}) {
    const userId = this.userInfo!.id;

    try {
      this.uploads = await this.getUploads({
        userid: this.showOnlyMine ? userId : undefined,
        collectionId: this.showOnlyInCollection ? this.collectionId : undefined,
        sortBy: this.sortUploadsBy.field,
        sortDirection: this.sortUploadsBy.direction,
        page: this.uploads?.page,
        pageSize: this.uploads?.pageSize,
        ...pageParams,
        ...this.filterUploadsBy,
      });
    } catch (e: unknown) {
      console.debug(e);
    }
  }

  private async fetchSearchValues() {
    try {
      const [crawlValues, workflowValues, uploadValues] = await Promise.all([
        this.getSearchValues("crawl"),
        this.getSearchValues("workflow"),
        this.getSearchValues("upload"),
      ]);
      this.crawlSearchValues = merge(crawlValues, workflowValues);
      this.uploadSearchValues = uploadValues;
    } catch (e: unknown) {
      console.debug(e);
    }
  }

  private async getCrawls(
    params: {
      userid?: string;
      collectionId?: string;
      cid?: string;
      firstSeed?: string;
    } & APIPaginationQuery &
      APISortQuery = {},
  ) {
    const query = queryString.stringify(
      {
        state: finishedCrawlStates,
        sortBy: "started",
        sortDirection: SortDirection.Descending,
        ...params,
      },
      {
        arrayFormat: "comma",
      },
    );
    const data = await this.api.fetch<APIPaginatedList<Crawl>>(
      `/orgs/${this.orgId}/crawls?${query}`,
    );

    return data;
  }

  private async getWorkflows(
    params: {
      userid?: string;
      name?: string;
      firstSeed?: string;
    } & APIPaginationQuery &
      APISortQuery = {},
  ) {
    const query = queryString.stringify({
      ...params,
    });
    const data = await this.api.fetch<APIPaginatedList<Workflow>>(
      `/orgs/${this.orgId}/crawlconfigs?${query}`,
    );

    return data;
  }

  private async getUploads(
    params: {
      userid?: string;
      collectionId?: string;
      name?: string;
    } & APIPaginationQuery &
      APISortQuery = {},
  ) {
    const query = queryString.stringify({
      state: "complete",
      ...params,
    });
    const data = await this.api.fetch<APIPaginatedList<Upload>>(
      `/orgs/${this.orgId}/uploads?${query}`,
    );

    return data;
  }

  private async getSearchValues(searchType: "crawl" | "upload" | "workflow") {
    if (searchType === "workflow") {
      return this.api.fetch<SearchValues>(
        `/orgs/${this.orgId}/crawlconfigs/search-values`,
      );
    }
    return this.api.fetch<SearchValues>(
      `/orgs/${this.orgId}/all-crawls/search-values?crawlType=${searchType}`,
    );
  }
}
