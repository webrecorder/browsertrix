import { ContextConsumer } from "@lit/context";
import { localized, msg, str } from "@lit/localize";
import { Task, TaskStatus } from "@lit/task";
import { deepArrayEquals } from "@lit/task/deep-equals.js";
import type {
  SlChangeEvent,
  SlCheckbox,
  SlSelect,
} from "@shoelace-style/shoelace";
import clsx from "clsx";
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { guard } from "lit/directives/guard.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import { when } from "lit/directives/when.js";
import queryString from "query-string";

import type { ArchivedItem, Crawl, ListArchivedItem, Workflow } from "./types";

import { BtrixElement } from "@/classes/BtrixElement";
import {
  type BtrixFilterChipChangeEvent,
  type FilterChip,
} from "@/components/ui/filter-chip";
import {
  parsePage,
  type PageChangeEvent,
  type Pagination,
} from "@/components/ui/pagination";
import type { BtrixSearchComboboxSelectEvent } from "@/components/ui/search-combobox";
import type { TagFilter } from "@/components/ui/tag-filter/tag-filter";
import type { BtrixChangeTagFilterEvent } from "@/components/ui/tag-filter/types";
import orgUploadsContext from "@/context/org-uploads";
import { ClipboardController } from "@/controllers/clipboard";
import PollTask from "@/controllers/poll";
import { SearchParamsValue } from "@/controllers/searchParamsValue";
import { type BtrixUserGuideShowEvent } from "@/events/btrix-user-guide-show";
import { type ArchivedItemCheckedEvent } from "@/features/archived-items/archived-item-list/types";
import { type BtrixChangeArchivedItemStateFilterEvent } from "@/features/archived-items/archived-item-state-filter";
import { type AddItemsSuccessEvent } from "@/features/archived-items/bulk-collection-items-dialog";
import { type ConfirmBulkDeleteEvent } from "@/features/archived-items/bulk-delete-items-dialog";
import { type BtrixChangeQARatingFilterEvent } from "@/features/archived-items/qa-rating-filter";
import { emptyMessage } from "@/layouts/emptyMessage";
import { listControls } from "@/layouts/listControls";
import { pageHeader } from "@/layouts/pageHeader";
import { pluralOfItemsSelected } from "@/plurals/items-selected";
import { CommonTab, OrgTab } from "@/routes";
import { AnalyticsTrackEvent } from "@/trackEvents";
import {
  APIErrorDetail,
  type APIPaginatedList,
  type APIPaginationQuery,
} from "@/types/api";
import { UPLOAD_STATES, type CrawlState } from "@/types/crawlState";
import { SortDirection } from "@/types/utils";
import { FeatureName, track } from "@/utils/analytics";
import { isApiError } from "@/utils/api";
import { pathForArchivedItem } from "@/utils/archived-items/pathForArchivedItem";
import {
  finishedCrawlStates,
  isActive,
  isCrawl,
  isSuccessfullyFinished,
  renderName,
  uploadStates,
} from "@/utils/crawler";
import { isNotEqual } from "@/utils/is-not-equal";
import { isArchivingDisabled } from "@/utils/orgs";
import {
  orderByDecoder,
  orderByEncoder,
  type SortableFields,
  type SortBy,
} from "@/utils/searchParams/sortBy";
import { tw } from "@/utils/tailwind";

type ArchivedItems = APIPaginatedList<ArchivedItem>;
type SearchFields = "id" | "name" | "firstSeed";
type SortField =
  | "finished"
  | "fileSize"
  | "reviewStatus"
  | "qaRunCount"
  | "lastQAState"
  | "lastQAStarted";

type Keys<T> = (keyof T)[];

const POLL_INTERVAL_SECONDS = 30;
const INITIAL_PAGE_SIZE = 20;
const FILTER_BY_CURRENT_USER_STORAGE_KEY = "btrix.filterByCurrentUser.crawls";
const sortableFields = {
  finished: {
    label: msg("Date Created"),
    defaultDirection: SortDirection.Descending,
  },
  fileSize: {
    label: msg("Size"),
    defaultDirection: SortDirection.Descending,
  },
  reviewStatus: {
    label: msg("QA Rating"),
    defaultDirection: SortDirection.Descending,
  },
  lastQAState: {
    label: msg("Latest Analysis Status"),
    defaultDirection: SortDirection.Descending,
  },
  lastQAStarted: {
    label: msg("Last Analysis Run"),
    defaultDirection: SortDirection.Descending,
  },
  qaRunCount: {
    label: msg("# of Analysis Runs"),
    defaultDirection: SortDirection.Descending,
  },
} as const satisfies SortableFields<SortField>;

const DEFAULT_SORT_BY = {
  field: "finished",
  direction: sortableFields["finished"].defaultDirection,
} as const satisfies SortBy<SortField>;

type FilterBy = {
  id?: string;
  name?: string;
  firstSeed?: string;
  state?: CrawlState[];
  reviewStatus?: readonly [number, number];
};

/**
 * An archived item can be any replayable crawl (i.e. crawl with WACZ files)
 * or an uploaded WACZ. Users can view, search, and filter archived items
 * from this page.
 */
@customElement("btrix-archived-items")
@localized()
export class CrawlsList extends BtrixElement {
  static FieldLabels: Record<SearchFields, string> = {
    id: msg("ID"),
    name: msg("Name"),
    firstSeed: msg("Crawl Start URL"),
  };

  // Update uploads list when user upload completes
  readonly #orgUploads = new ContextConsumer(this, {
    context: orgUploadsContext,
    subscribe: true,
    callback: (value) => {
      if (Object.values(value).some(({ loaded, total }) => loaded === total)) {
        void this.activeUploadsTotalTask.run();

        if (this.itemType === "upload") {
          void this.archivedItemsTask.run();
        }
      }
    },
  });

  @property({ type: Boolean })
  isCrawler!: boolean;

  @property({ type: String })
  itemType: ArchivedItem["type"] | null = null;

  @property({ type: Boolean, noAccessor: true })
  bulkActions = false;

  @state()
  private pagination: Required<APIPaginationQuery> = {
    page: parsePage(new URLSearchParams(location.search).get("page")),
    pageSize: INITIAL_PAGE_SIZE,
  };

  @query("btrix-pagination")
  private readonly paginationElement?: Pagination;

  @state()
  private searchOptions: Record<string, string>[] = [];

  private readonly orderBy = new SearchParamsValue<SortBy<SortField>>(
    this,
    orderByEncoder<SortField>({ defaultSort: DEFAULT_SORT_BY, sortableFields }),
    orderByDecoder<SortField>({ defaultSort: DEFAULT_SORT_BY, sortableFields }),
  );

  private readonly filterByCurrentUser = new SearchParamsValue<boolean>(
    this,
    (value, params) => {
      if (value) {
        params.set("mine", "true");
      } else {
        params.delete("mine");
      }
      return params;
    },
    (params) => params.get("mine") === "true",
    {
      initial: (initialValue) =>
        window.sessionStorage.getItem(FILTER_BY_CURRENT_USER_STORAGE_KEY) ===
          "true" ||
        initialValue ||
        false,
    },
  );
  private readonly filterByTags = new SearchParamsValue<string[] | undefined>(
    this,
    (value, params) => {
      params.delete("tags");
      value?.forEach((v) => {
        params.append("tags", v);
      });
      return params;
    },
    (params) => params.getAll("tags"),
  );

  private readonly filterByTagsType = new SearchParamsValue<"and" | "or">(
    this,
    (value, params) => {
      if (value === "and") {
        params.set("tagsType", value);
      } else {
        params.delete("tagsType");
      }
      return params;
    },
    (params) => (params.get("tagsType") === "and" ? "and" : "or"),
  );

  private readonly filterBy = new SearchParamsValue<FilterBy>(
    this,
    (value, params) => {
      const keys = [
        "id",
        "name",
        "firstSeed",
        "state",
        "reviewStatus",
      ] as (keyof FilterBy)[];
      keys.forEach((key) => {
        if (value[key] == null) {
          params.delete(key);
        } else {
          switch (key) {
            case "id":
            case "firstSeed":
            case "name":
              params.set(key, value[key]);
              break;
            case "state":
              params.delete("status");
              value[key].forEach((state) => {
                params.append("status", state);
              });
              break;
            case "reviewStatus":
              params.set(key, `${value[key][0]}-${value[key][1]}`);
          }
        }
      });
      return params;
    },
    (params) => {
      const state = params.getAll("status") as CrawlState[];

      const range = params
        .get("reviewStatus")
        ?.split("-")
        .filter((n) => n)
        .map((n) => Math.max(1, Math.min(5, parseInt(n))))
        .sort();
      const reviewStatus = range
        ? ([range[0] ?? 1, range[1] ?? 5] as const)
        : undefined;

      const values = {
        id: params.get("id") ?? undefined,
        name: params.get("name") ?? undefined,
        firstSeed: params.get("firstSeed") ?? undefined,
        state: state.length ? state : undefined,
        reviewStatus,
      };

      if (Object.values(values).some((v) => v !== undefined)) {
        return values;
      }

      // Since all values are optional, this can lead to an object with all undefined values,
      // which should be considered equivalent to when all key-values are deleted from search params
      return {};
    },
  );

  @state()
  private itemToEdit: ArchivedItem | null = null;

  @state()
  private itemToDelete: ArchivedItem | null = null;

  @state()
  private openDialog?:
    | "edit"
    | "delete"
    | "bulkDelete"
    | "bulkAddToCollection"
    | "upload";

  @query("#stateSelect")
  stateSelect?: SlSelect;

  @query("btrix-tag-filter")
  private readonly tagFilter?: TagFilter | null;

  /**
   * Track visible items (i.e. items on current page) to compare with selected items for bulk actions
   */
  private visibleItems = new Map</* ID: */ string, ListArchivedItem>();

  @state()
  selectedItemIds = new Set<string>();

  private get hasFiltersSet() {
    return [
      this.filterBy.value.id,
      this.filterBy.value.firstSeed,
      this.filterBy.value.name,
      this.filterBy.value.state?.length || undefined,
      this.filterBy.value.reviewStatus,
      this.filterByCurrentUser.value || undefined,
      this.filterByTags.value?.length || undefined,
    ].some((v) => v !== undefined);
  }

  private clearFilters() {
    this.filterBy.setValue({});
    this.filterByCurrentUser.setValue(false);
    this.filterByTags.setValue([]);
    this.filterByTagsType.setValue("or");
  }

  private readonly archivedItemsTask = new PollTask(this, {
    task: async (
      [
        itemType,
        pagination,
        orderBy,
        filterBy,
        filterByCurrentUser,
        filterByTags,
        filterByTagsType,
      ],
      { signal },
    ) => {
      try {
        const data = await this.getArchivedItems(
          {
            itemType,
            pagination,
            orderBy,
            filterBy,
            filterByCurrentUser,
            filterByTags,
            filterByTagsType,
            state: filterBy.state?.length
              ? filterBy.state
              : itemType === "upload"
                ? uploadStates
                : finishedCrawlStates,
          },
          signal,
        );

        this.visibleItems = new Map(data.items.map((item) => [item.id, item]));
        this.selectedItemIds = this.selectedItemIds.intersection(
          this.visibleItems,
        );

        return data;
      } catch (e) {
        if ((e as Error).name === "AbortError") {
          console.debug("Fetch archived items aborted to throttle");
        } else {
          this.notify.toast({
            message: msg(
              "Sorry, couldn’t retrieve archived items at this time.",
            ),
            variant: "danger",
            icon: "exclamation-octagon",
            id: "archived-item-fetch-error",
          });
        }
        throw e;
      }
    },
    args: () =>
      // TODO consolidate filters into single fetch params
      [
        this.itemType,
        this.pagination,
        this.orderBy.value,
        this.filterBy.value,
        this.filterByCurrentUser.value,
        this.filterByTags.value,
        this.filterByTagsType.value,
      ] as const,
    argsEqual: deepArrayEquals,
    timeoutSeconds: POLL_INTERVAL_SECONDS,
  });

  private readonly activeUploadsTotalTask = new PollTask(this, {
    task: async (_args, { signal }) => {
      const data = await this.getArchivedItems(
        {
          itemType: "upload",
          state: UPLOAD_STATES,
          pagination: {
            page: 1,
            pageSize: 1,
          },
        },
        signal,
      );

      return data.total;
    },
    args: () => [] as const,
    timeoutSeconds: POLL_INTERVAL_SECONDS,
  });

  private readonly deleteItemsTask = new Task(this, {
    autoRun: false,
    task: async ([ids], { signal }) => {
      if (!ids) return;

      try {
        const _data = await this.api.fetch(
          `/orgs/${this.orgId}/all-crawls/delete`,
          {
            method: "POST",
            body: JSON.stringify({
              crawl_ids: ids,
            }),
            signal,
          },
        );

        ids.forEach((id) => this.visibleItems.delete(id));
        this.selectedItemIds = this.selectedItemIds.difference(new Set(ids));

        void this.archivedItemsTask.run();

        this.notify.toast({
          message: msg(str`Successfully deleted archived item.`),
          variant: "success",
          icon: "check2-circle",
          id: "archived-item-deleted",
        });

        this.tagFilter?.refreshOrgTags();
      } catch (err) {
        let title = "";
        let message: string | TemplateResult = msg(
          str`Sorry, couldn’t delete archived items at this time.`,
        );
        if (isApiError(err)) {
          // TODO Automatically try deleting items once API returns all IDs
          // https://github.com/webrecorder/browsertrix/issues/3649
          if (err.statusCode === 404) {
            title = msg("Some items cannot be deleted");

            message = msg("Please check selected items and try again.");
          } else if (err.errorCode === APIErrorDetail.NotAllowed) {
            title = msg("Some items cannot be deleted");
            message = `${msg("Only org owners can delete other users' archived items.")} ${msg("Please deselect items and try again.")}`;
          }
        }
        this.notify.toast({
          title,
          message: message,
          variant: "danger",
          icon: "exclamation-octagon",
        });

        // Reload items in the case of 404
        void this.archivedItemsTask.run();
      }
    },
    args: () => [undefined] as readonly [undefined | string[]],
  });

  // For fuzzy search:
  private readonly searchKeys = ["id", "name", "firstSeed"];

  private get selectedSearchFilterKey() {
    return (
      Object.keys(CrawlsList.FieldLabels) as Keys<typeof CrawlsList.FieldLabels>
    ).find((key) => Boolean(this.filterBy.value[key]));
  }

  constructor() {
    super();
    this.filterByCurrentUser.setValue(
      window.sessionStorage.getItem(FILTER_BY_CURRENT_USER_STORAGE_KEY) ===
        "true",
    );
  }

  protected willUpdate(
    changedProperties: PropertyValues<this> & Map<string, unknown>,
  ) {
    if (
      changedProperties.has("filterByCurrentUser.internalValue") ||
      changedProperties.has("filterBy.internalValue") ||
      changedProperties.has("orderBy.internalValue") ||
      changedProperties.has("itemType") ||
      changedProperties.has("filterByTags.internalValue") ||
      changedProperties.has("filterByTagsType.internalValue")
    ) {
      if (
        changedProperties.has("itemType") &&
        changedProperties.get("itemType")
      ) {
        this.orderBy.setValue({
          field: "finished",
          direction: sortableFields["finished"].defaultDirection,
        });
      }
      this.paginationElement?.setPage(1, { dispatch: true, replace: true });

      if (changedProperties.has("filterByCurrentUser")) {
        window.sessionStorage.setItem(
          FILTER_BY_CURRENT_USER_STORAGE_KEY,
          this.filterByCurrentUser.value.toString(),
        );
      }
    }

    if (changedProperties.has("itemType")) {
      if (
        this.itemType === "upload" &&
        this.activeUploadsTotalTask.previousValue !== undefined
      ) {
        void this.activeUploadsTotalTask.run();
      }

      if (changedProperties.get("itemType") !== undefined) {
        this.filterBy.setValue({});
      }

      void this.fetchConfigSearchValues();
    }
  }

  render() {
    const listTypes: {
      itemType: ArchivedItem["type"] | null;
      label: string;
      icon?: string;
      badge?: () => TemplateResult | void;
    }[] = [
      {
        itemType: null,
        icon: "file-zip-fill",
        label: msg("All Items"),
      },
      {
        itemType: "crawl",
        icon: "gear-wide-connected",
        label: msg("Crawled Items"),
      },
      {
        itemType: "upload",
        icon: "upload",
        label: msg("Uploads"),
        badge: this.renderUploadsBadge,
      },
    ];

    return html`
      <main>
        <div class="contents">
          ${pageHeader({
            title: msg("Archived Items"),
            actions: this.isCrawler
              ? html`
                  <sl-tooltip
                    content=${msg("Org Storage Full")}
                    ?disabled=${!this.org?.storageQuotaReached}
                  >
                    <sl-button
                      size="small"
                      variant="primary"
                      @click=${() => {
                        this.openDialog = "upload";

                        track(AnalyticsTrackEvent.ClickCreateNew, {
                          feature_name: FeatureName.upload,
                        });
                      }}
                      ?disabled=${isArchivingDisabled(this.org)}
                    >
                      <sl-icon slot="prefix" name="upload"></sl-icon>
                      ${msg("Upload WACZ")}
                    </sl-button>
                  </sl-tooltip>
                `
              : nothing,
            classNames: tw`mb-3`,
          })}
          <div class="mb-3 flex gap-2">
            ${listTypes.map(({ label, itemType, icon, badge }) => {
              const isSelected = itemType === this.itemType;
              return html` <btrix-navigation-button
                ?active=${isSelected}
                href=${`${this.navigate.orgBasePath}/items${
                  itemType ? `/${itemType}` : ""
                }`}
                @click=${this.navigate.link}
                size="small"
              >
                ${icon ? html`<sl-icon name=${icon}></sl-icon>` : ""}
                <span>${label}</span>
                ${badge ? badge() : nothing}
              </btrix-navigation-button>`;
            })}
          </div>
          ${listControls({
            renderSearchControl: this.renderSearch,
            renderSortControl: this.renderSortControl,
            renderFilterControl: this.renderFilterControl,
            renderBulkActionsControl:
              this.isCrawler && this.bulkActions
                ? this.renderBulkActionsControl
                : undefined,
          })}
        </div>

        ${this.archivedItemsTask.render({
          initial: () => html`
            <div class="my-12 flex w-full items-center justify-center text-2xl">
              <sl-spinner></sl-spinner>
            </div>
          `,
          pending: () =>
            // TODO differentiate between pending between poll and
            // pending from user action, in order to show loading indicator
            this.archivedItemsTask.value
              ? // Render previous value while latest is loading
                this.renderArchivedItems(this.archivedItemsTask.value)
              : nothing,
          complete: this.renderArchivedItems,
        })}
      </main>
      ${when(
        this.isCrawler && this.orgId,
        () => html`
          <btrix-file-uploader
            ?open=${this.openDialog === "upload"}
            @sl-after-hide=${(e: CustomEvent) => {
              e.stopPropagation();
              this.openDialog = undefined;
            }}
          ></btrix-file-uploader>
        `,
      )}
    `;
  }

  private readonly renderUploadsBadge = () => {
    const total = this.activeUploadsTotalTask.value;

    if (!total) return;

    return html`<btrix-badge variant="notification" pill>
      ${this.localize.number(total, { notation: "compact" })}
    </btrix-badge>`;
  };

  private readonly renderArchivedItems = ({
    items,
    page,
    total,
    pageSize,
  }: APIPaginatedList<ArchivedItem>) => html`
    <section class="group lg:mx-1">
      ${items.length
        ? html`
            <btrix-archived-item-list .listType=${this.itemType}>
              ${when(
                this.isCrawler && this.bulkActions,
                () => html`
                  <btrix-table-header-cell slot="checkboxCell" class="pl-3">
                    <span class="sr-only"
                      >${msg("Selected for bulk actions")}</span
                    >
                    ${this.renderSelectAll()}
                  </btrix-table-header-cell>
                `,
              )}
              <btrix-table-header-cell slot="actionCell" class="p-0">
                <span class="sr-only">${msg("Row actions")}</span>
              </btrix-table-header-cell>
              ${repeat(items, ({ id }) => id, this.renderArchivedItem)}
            </btrix-archived-item-list>
          `
        : this.renderEmptyState()}
    </section>
    ${when(
      total > pageSize,
      () => html`
        <footer class="mt-6 flex justify-center">
          <btrix-pagination
            page=${page}
            totalCount=${total}
            size=${pageSize}
            @page-change=${async (e: PageChangeEvent) => {
              this.pagination = {
                ...this.pagination,
                page: e.detail.page,
              };
              await this.updateComplete;

              // Scroll to top of list
              // TODO once deep-linking is implemented, scroll to top of pushstate
              this.scrollIntoView({ behavior: "smooth" });
            }}
          ></btrix-pagination>
        </footer>
      `,
    )}
    ${this.itemToEdit
      ? html`
          <btrix-item-metadata-editor
            .item=${this.itemToEdit}
            ?open=${this.openDialog === "edit"}
            @request-close=${() => (this.openDialog = undefined)}
            @updated=${() => {
              /* TODO fetch current page or single crawl */
              void this.archivedItemsTask.run();
              this.tagFilter?.refreshOrgTags();
            }}
          ></btrix-item-metadata-editor>
        `
      : nothing}

    <btrix-delete-item-dialog
      .item=${this.itemToDelete || undefined}
      ?open=${this.openDialog === "delete"}
      @sl-after-hide=${() => (this.openDialog = undefined)}
      @btrix-confirm=${async () => {
        this.openDialog = undefined;
        if (this.itemToDelete) {
          await this.deleteItem(this.itemToDelete);
        }
      }}
    >
      ${this.itemToDelete?.finished && isCrawl(this.itemToDelete)
        ? html`<strong slot="name" class="font-semibold"
            >${renderName(this.itemToDelete)}
            (${this.localize.date(this.itemToDelete.finished)})</strong
          >`
        : nothing}
    </btrix-delete-item-dialog>

    ${this.renderBulkActionsDialog()}
  `;

  private readonly renderSortControl = () => {
    const options = Object.entries(sortableFields).map(
      ([value, { label }]) => html`
        <sl-option value=${value}>${label}</sl-option>
      `,
    );
    return html`
      <sl-select
        id="sort-select"
        class="flex-1 md:min-w-[9.2rem]"
        size="small"
        pill
        value=${this.orderBy.value.field}
        @sl-change=${(e: Event) => {
          const field = (e.target as HTMLSelectElement).value as SortField;
          this.orderBy.setValue({
            field: field,
            direction: sortableFields[field].defaultDirection,
          });
        }}
      >
        ${options}
      </sl-select>
      <sl-tooltip
        content=${this.orderBy.value.direction === SortDirection.Ascending
          ? msg("Sort in descending order")
          : msg("Sort in ascending order")}
      >
        <sl-icon-button
          name=${this.orderBy.value.direction === SortDirection.Ascending
            ? "sort-up-alt"
            : "sort-down"}
          class="text-base"
          label=${this.orderBy.value.direction === SortDirection.Ascending
            ? msg("Sort Descending")
            : msg("Sort Ascending")}
          @click=${() => {
            this.orderBy.setValue({
              ...this.orderBy.value,
              direction: this.orderBy.value.direction * -1,
            });
          }}
        ></sl-icon-button>
      </sl-tooltip>
    `;
  };

  private readonly renderFilterControl = () => {
    return html`<btrix-archived-item-state-filter
        itemType=${ifDefined(this.itemType ?? undefined)}
        .states=${this.filterBy.value.state}
        @btrix-change=${(e: BtrixChangeArchivedItemStateFilterEvent) => {
          const value = e.detail.value.length ? e.detail.value : undefined;

          if (isNotEqual(value, this.filterBy.value.state)) {
            this.filterBy.setValue({
              ...this.filterBy.value,
              state: value,
            });
          }
        }}
      ></btrix-archived-item-state-filter>

      <btrix-tag-filter
        tagType=${this.itemType === "crawl"
          ? "archived-item-crawl"
          : this.itemType === "upload"
            ? "upload"
            : "archived-item"}
        .tags=${this.filterByTags.value}
        @btrix-change=${(e: BtrixChangeTagFilterEvent) => {
          this.filterByTags.setValue(e.detail.value?.tags || []);
          this.filterByTagsType.setValue(e.detail.value?.type || "or");
        }}
      ></btrix-tag-filter>

      <btrix-qa-review-filter
        .qaRatingRange=${this.filterBy.value.reviewStatus ?? null}
        @btrix-change=${(e: BtrixChangeQARatingFilterEvent) => {
          const value = e.detail.value ?? undefined;

          if (this.filterBy.value.reviewStatus !== value) {
            this.filterBy.setValue({
              ...this.filterBy.value,
              reviewStatus: value,
            });
          }
        }}
      ></btrix-qa-review-filter>

      ${this.userInfo?.id
        ? html`<btrix-filter-chip
            ?checked=${this.filterByCurrentUser.value}
            @btrix-change=${(e: BtrixFilterChipChangeEvent) => {
              const { checked } = e.target as FilterChip;
              this.filterByCurrentUser.setValue(Boolean(checked));
            }}
          >
            ${msg("Mine")}
          </btrix-filter-chip> `
        : ""}
      ${when(
        this.hasFiltersSet,
        () => html`
          <sl-button
            class="[--sl-color-primary-600:var(--sl-color-neutral-500)] part-[label]:font-medium"
            size="small"
            variant="text"
            @click=${this.clearFilters}
          >
            <sl-icon slot="prefix" name="x-lg"></sl-icon>
            ${msg("Clear All")}
          </sl-button>
        `,
      )}`;
  };

  private renderSelectAll() {
    const selected = this.selectedItemIds;
    const selectedCount = selected.size;
    const anySelected = selectedCount > 0;

    return html`<sl-tooltip
      content=${msg("Select All Visible")}
      hoist
      ?disabled=${anySelected}
    >
      <sl-icon-button
        class=${clsx(
          tw`text-base opacity-0 transition-opacity part-[base]:p-0 group-hover:[&:not([disabled])]:opacity-100`,
          anySelected ? tw`pointer-events-none` : tw`focus:opacity-100`,
        )}
        name="check2-all"
        ?disabled=${anySelected}
        label=${msg("Select All Visible")}
        @click=${() => {
          this.selectAll();
        }}
      ></sl-icon-button>
    </sl-tooltip>`;
  }

  private readonly renderBulkActionsControl = () => {
    const visibleCount = this.visibleItems.size;
    const selected = this.selectedItemIds;
    const selectedCount = selected.size;
    const anySelected = selectedCount > 0;
    const allSelected = anySelected && selectedCount === visibleCount;
    const someSelected = anySelected && selectedCount !== visibleCount;

    return html`<div class="flex min-h-8 items-center gap-4">
        <sl-checkbox
          class="leading-none part-[label]:sr-only"
          ?checked=${allSelected}
          ?indeterminate=${someSelected}
          @sl-change=${(e: SlChangeEvent) => {
            const checked = (e.target as SlCheckbox).checked;

            if (checked) {
              this.selectAll();
            } else {
              this.clearSelection();
            }
          }}
        >
          ${msg("Select Visible")}
        </sl-checkbox>

        ${pluralOfItemsSelected(selectedCount)}
      </div>

      ${anySelected
        ? html`<sl-divider class="ml-3 mr-1 h-6" vertical></sl-divider>
            <sl-tooltip content=${msg("Add to Collection")} hoist>
              <sl-icon-button
                class="text-base"
                name="collection"
                label=${msg("Add to Collection")}
                @click=${() => (this.openDialog = "bulkAddToCollection")}
              ></sl-icon-button>
            </sl-tooltip>
            <sl-tooltip content=${msg("Delete Items")} hoist>
              <sl-icon-button
                class="text-base hover:text-danger focus:text-danger"
                name="trash3"
                label=${msg("Delete Items")}
                @click=${() => (this.openDialog = "bulkDelete")}
              ></sl-icon-button>
            </sl-tooltip>`
        : nothing} `;
  };

  private readonly renderSearch = () => {
    return html`
      <btrix-search-combobox
        .searchKeys=${this.searchKeys}
        .searchOptions=${this.searchOptions}
        .keyLabels=${CrawlsList.FieldLabels}
        size="small"
        selectedKey=${ifDefined(this.selectedSearchFilterKey)}
        searchByValue=${ifDefined(
          this.selectedSearchFilterKey &&
            this.filterBy.value[this.selectedSearchFilterKey],
        )}
        placeholder=${this.itemType === "upload"
          ? msg("Search all uploads by name or ID")
          : this.itemType === "crawl"
            ? msg("Search all crawls by name, crawl start URL, or ID")
            : msg("Search all items by name, crawl start URL, or ID")}
        @btrix-select=${(e: BtrixSearchComboboxSelectEvent) => {
          const { key, value } = e.detail.item;

          if (key == null) return;

          this.filterBy.setValue({
            ...this.filterBy.value,
            [key]: value,
          });
        }}
        @btrix-clear=${() => {
          const {
            id: _id,
            name: _name,
            firstSeed: _firstSeed,
            ...otherFilters
          } = this.filterBy.value;
          this.filterBy.setValue(otherFilters);
        }}
      >
      </btrix-search-combobox>
    `;
  };

  private readonly renderArchivedItem = (item: ArchivedItem) => html`
    <btrix-archived-item-list-item
      href=${`${this.navigate.orgBasePath}/${pathForArchivedItem(item)}`}
      .item=${item}
      ?checkbox=${this.isCrawler && this.bulkActions}
      ?checked=${this.selectedItemIds.has(item.id)}
      @btrix-change=${(e: ArchivedItemCheckedEvent) => {
        if (e.detail.value.checked) {
          this.selectedItemIds.add(item.id);
        } else {
          this.selectedItemIds.delete(item.id);
        }

        this.selectedItemIds = new Set(this.selectedItemIds);
      }}
    >
      <btrix-table-cell slot="actionCell" class="p-0">
        <btrix-overflow-dropdown>
          <sl-menu>${this.renderMenuItems(item)}</sl-menu>
        </btrix-overflow-dropdown>
      </btrix-table-cell>
    </btrix-archived-item-list-item>
  `;

  private readonly renderMenuItems = (item: ArchivedItem) => {
    // HACK shoelace doesn't current have a way to override non-hover
    // color without resetting the --sl-color-neutral-700 variable
    const authToken = this.authState?.headers.Authorization.split(" ")[1];

    return html`
      ${when(
        this.isCrawler,
        () => html`
          <sl-menu-item
            @click=${async () => {
              this.itemToEdit = item;
              await this.updateComplete;
              this.openDialog = "edit";
            }}
          >
            <sl-icon name="pencil" slot="prefix"></sl-icon>
            ${msg("Edit Archived Item")}
          </sl-menu-item>
          <sl-divider></sl-divider>
        `,
      )}
      ${when(
        isSuccessfullyFinished(item),
        () => html`
          <btrix-menu-item-link
            href=${`/api/orgs/${this.orgId}/all-crawls/${item.id}/download?auth_bearer=${authToken}&preferSingleWACZ=true`}
            download
          >
            <sl-icon name="cloud-download" slot="prefix"></sl-icon>
            ${msg("Download Item")}
            ${item.fileSize
              ? html` <btrix-badge slot="suffix"
                  >${this.localize.bytes(item.fileSize)}</btrix-badge
                >`
              : nothing}
          </btrix-menu-item-link>
          <sl-divider></sl-divider>
        `,
      )}
      ${item.type === "crawl"
        ? html`
            <sl-menu-item
              @click=${() =>
                this.navigate.to(
                  `${this.navigate.orgBasePath}/workflows/${item.cid}`,
                )}
            >
              <sl-icon name="arrow-return-right" slot="prefix"></sl-icon>
              ${msg("Go to Workflow")}
            </sl-menu-item>
            <sl-menu-item
              @click=${() => ClipboardController.copyToClipboard(item.cid)}
            >
              <sl-icon name="copy" slot="prefix"></sl-icon>
              ${msg("Copy Workflow ID")}
            </sl-menu-item>
          `
        : nothing}

      <sl-menu-item
        @click=${() =>
          ClipboardController.copyToClipboard(item.tags.join(", "))}
        ?disabled=${!item.tags.length}
      >
        <sl-icon name="tags" slot="prefix"></sl-icon>
        ${msg("Copy Tags")}
      </sl-menu-item>
      <sl-menu-item
        @click=${() => ClipboardController.copyToClipboard(item.id)}
      >
        <sl-icon name="copy" slot="prefix"></sl-icon>
        ${msg("Copy Item ID")}
      </sl-menu-item>
      ${when(
        this.isCrawler && (item.type === "crawl" || !isActive(item)),
        () => html`
          <sl-divider></sl-divider>
          <sl-menu-item
            class="menu-item-danger"
            @click=${() => this.confirmDeleteItem(item)}
          >
            <sl-icon name="trash3" slot="prefix"></sl-icon>
            ${isSuccessfullyFinished(item)
              ? msg("Delete Archived Item")
              : msg("Delete Failed Item")}
          </sl-menu-item>
        `,
      )}
    `;
  };

  private renderBulkActionsDialog() {
    const deletionInProgress =
      this.deleteItemsTask.status === TaskStatus.PENDING;
    const dialogs = () => {
      const selected = true;
      const notSelected = false;
      const group = Map.groupBy([...this.visibleItems.values()], (item) =>
        this.selectedItemIds.has(item.id) ? selected : notSelected,
      );
      const items = group.get(selected);

      return html`<btrix-bulk-collection-items-dialog
          .items=${items || []}
          ?open=${this.openDialog === "bulkAddToCollection"}
          @sl-after-hide=${() => (this.openDialog = undefined)}
          @btrix-success=${(e: AddItemsSuccessEvent) => {
            this.notify.toast({
              title: msg("Successfully added items"),
              message: html`<btrix-link
                href="${this.navigate
                  .orgBasePath}/${OrgTab.Collections}/${CommonTab.View}/${e
                  .detail.collectionId}"
                >${msg("View collection")}</btrix-link
              >`,
              variant: "success",
              icon: "check2-circle",
              id: "bulk-collection-items-status",
            });
          }}
          @btrix-abort=${() => {
            this.notify.toast({
              message: msg("Canceled adding items to collection."),
              variant: "warning",
              icon: "exclamation-circle",
              id: "bulk-collection-items-status",
            });
          }}
        ></btrix-bulk-collection-items-dialog>

        <btrix-bulk-delete-items-dialog
          .items=${items || []}
          ?open=${this.openDialog === "bulkDelete"}
          ?inProgress=${deletionInProgress}
          @sl-after-hide=${() => (this.openDialog = undefined)}
          @btrix-confirm=${async (e: ConfirmBulkDeleteEvent) => {
            const { itemIds } = e.detail;

            if (itemIds?.length) {
              await this.deleteItemsTask.run([itemIds]);
            }
            this.openDialog = undefined;
          }}
        ></btrix-bulk-delete-items-dialog>`;
    };

    return guard(
      [
        this.selectedItemIds,
        this.openDialog === "bulkAddToCollection" ||
          this.openDialog === "bulkDelete",
        deletionInProgress,
      ],
      dialogs,
    );
  }

  private renderEmptyState() {
    if (this.hasFiltersSet) {
      return html`
        <div class="rounded-lg border bg-neutral-50 p-4">
          <p class="text-center">
            <span class="text-neutral-400"
              >${msg("No matching items found.")}</span
            >
            <button
              class="font-medium text-neutral-500 underline hover:no-underline"
              @click=${() => {
                this.clearFilters();
                if (this.stateSelect) {
                  // TODO pass in value to sl-select after upgrading
                  // shoelace to >=2.0.0-beta.88. Passing an array value
                  // using beta.85 is currently buggy.
                  this.stateSelect.value = [];
                }
              }}
            >
              ${msg("Clear search and filters")}
            </button>
          </p>
        </div>
      `;
    }

    if (this.pagination.page && this.pagination.page > 1) {
      return html`
        <div class="border-b border-t py-5">
          <p class="text-center text-neutral-500">
            ${msg("Could not find page.")}
          </p>
        </div>
      `;
    }

    if (this.itemType === "upload") {
      return html`
        <div class="border-b border-t py-5">
          <p class="text-center text-neutral-500">${msg("No uploads yet.")}</p>
        </div>
      `;
    }

    if (this.itemType === "crawl") {
      return html`
        <div class="border-b border-t py-5">
          <p class="text-center text-neutral-500">
            ${msg("No crawled items yet.")}
          </p>
        </div>
      `;
    }

    const message = msg("Your org doesn’t have any archived items yet.");
    const guideButton = html`<sl-button
      variant="text"
      @click=${() => {
        this.dispatchEvent(
          new CustomEvent<BtrixUserGuideShowEvent["detail"]>(
            "btrix-user-guide-show",
            {
              detail: { path: "archived-items" },
              bubbles: true,
              composed: true,
            },
          ),
        );
      }}
    >
      <sl-icon slot="prefix" name="book"></sl-icon>
      ${msg("Read Guide")}
    </sl-button>`;

    if (this.isCrawler) {
      return emptyMessage({
        classNames: tw`border-y`,
        message,
        detail: msg(
          "Archived items are the result of a web archiving process, like crawl workflows.",
        ),
        actions: html`<sl-button
            @click=${() => {
              this.openDialog = "upload";

              track(AnalyticsTrackEvent.ClickCreateNew, {
                feature_name: FeatureName.upload,
              });
            }}
            ?disabled=${isArchivingDisabled(this.org)}
          >
            <sl-icon slot="prefix" name="plus-lg"></sl-icon>
            ${msg("Import Archived Item")}
          </sl-button>
          ${guideButton}`,
      });
    }

    return emptyMessage({
      classNames: tw`border-y`,
      message,
      actions: guideButton,
    });
  }

  private selectAll() {
    this.selectedItemIds = new Set(this.visibleItems.keys());
  }

  private clearSelection() {
    this.selectedItemIds = new Set();
  }

  private async getArchivedItems(
    params: {
      itemType: CrawlsList["itemType"];
      state: readonly CrawlState[];
      pagination: CrawlsList["pagination"];
      orderBy?: CrawlsList["orderBy"]["value"];
      filterBy?: CrawlsList["filterBy"]["value"];
      filterByCurrentUser?: CrawlsList["filterByCurrentUser"]["value"];
      filterByTags?: CrawlsList["filterByTags"]["value"];
      filterByTagsType?: CrawlsList["filterByTagsType"]["value"];
    },
    signal: AbortSignal,
  ) {
    const { id, ...filterBy } = params.filterBy || {};
    const query = queryString.stringify(
      {
        ...filterBy,
        ids: id ? [id] : undefined,
        page: params.pagination.page,
        pageSize: params.pagination.pageSize,
        tags: params.filterByTags,
        tagMatch: params.filterByTagsType,
        userid: params.filterByCurrentUser ? this.userInfo!.id : undefined,
        sortBy: params.orderBy?.field,
        sortDirection: params.orderBy?.direction,
        crawlType: params.itemType ?? undefined,
        state: params.state,
      },
      {
        arrayFormat: "none",
      },
    );

    return this.api.fetch<ArchivedItems>(
      `/orgs/${this.orgId}/all-crawls?${query}`,
      { signal },
    );
  }

  private async fetchConfigSearchValues() {
    try {
      const query = queryString.stringify({
        crawlType: this.itemType ?? undefined,
      });
      const data: {
        ids: string[];
        names: string[];
        descriptions: string[];
        firstSeeds: string[];
      } = await this.api.fetch(
        `/orgs/${this.orgId}/all-crawls/search-values?${query}`,
      );

      // Update search/filter collection
      const toSearchItem = (key: SearchFields) => (value: string) => ({
        [key]: value,
      });
      this.searchOptions = [
        ...data.ids.map(toSearchItem("id")),
        ...data.names.map(toSearchItem("name")),
        ...data.firstSeeds.map(toSearchItem("firstSeed")),
      ];
    } catch (e) {
      console.debug(e);
    }
  }

  private readonly confirmDeleteItem = (item: ArchivedItem) => {
    this.itemToDelete = item;
    this.openDialog = "delete";
  };

  private async deleteItem(item: ArchivedItem) {
    let apiPath;

    switch (this.itemType) {
      case "crawl":
        apiPath = "crawls";
        break;
      case "upload":
        apiPath = "uploads";
        break;
      default:
        apiPath = "all-crawls";
        break;
    }

    try {
      const _data = await this.api.fetch(
        `/orgs/${item.oid}/${apiPath}/delete`,
        {
          method: "POST",
          body: JSON.stringify({
            crawl_ids: [item.id],
          }),
        },
      );

      this.visibleItems.delete(item.id);

      // TODO eager list update before server response
      void this.archivedItemsTask.run();
      // const { items, ...crawlsData } = this.archivedItems!;
      this.itemToDelete = null;
      // this.archivedItems = {
      //   ...crawlsData,
      //   items: items.filter((c) => c.id !== item.id),
      // };
      this.notify.toast({
        message: msg(str`Successfully deleted archived item.`),
        variant: "success",
        icon: "check2-circle",
        id: "archived-item-deleted",
      });

      this.tagFilter?.refreshOrgTags();
    } catch (e) {
      if (this.itemToDelete) {
        this.confirmDeleteItem(this.itemToDelete);
      }
      let message = msg(
        str`Sorry, couldn't delete archived item at this time.`,
      );
      if (isApiError(e)) {
        if (e.errorCode == APIErrorDetail.NotAllowed) {
          message = msg(
            str`Only org owners can delete other users' archived items.`,
          );
        } else if (e.message) {
          message = e.message;
        }
      }
      this.notify.toast({
        message: message,
        variant: "danger",
        icon: "exclamation-octagon",
      });
    }
  }

  async getWorkflow(crawl: Crawl): Promise<Workflow> {
    const data: Workflow = await this.api.fetch(
      `/orgs/${crawl.oid}/crawlconfigs/${crawl.cid}`,
    );

    return data;
  }
}
