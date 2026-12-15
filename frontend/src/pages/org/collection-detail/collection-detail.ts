import { consume, ContextConsumer, provide } from "@lit/context";
import { localized, msg, str } from "@lit/localize";
import { Task, TaskStatus } from "@lit/task";
import { deepArrayEquals } from "@lit/task/deep-equals.js";
import clsx from "clsx";
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { choose } from "lit/directives/choose.js";
import { guard } from "lit/directives/guard.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import { until } from "lit/directives/until.js";
import { when } from "lit/directives/when.js";
import queryString from "query-string";
import type {
  ReplayWebPage,
  RwpPageLoadingEvent,
  RwpUrlChangeEvent,
} from "replaywebpage";

import {
  CollectionSearchParam,
  EditingSearchParamValue,
  Tab,
  type CollectionSavedEvent,
  type Dialog,
  type OpenDialogEventDetail,
} from "./types";
import { getThumbnailBlob } from "./utils/getThumbnailBlob";

import { BtrixElement } from "@/classes/BtrixElement";
import type { MarkdownEditor } from "@/components/ui/markdown-editor";
import { parsePage, type PageChangeEvent } from "@/components/ui/pagination";
import orgUploadsContext from "@/context/org-uploads";
import { OrgUploadsContextController } from "@/context/org-uploads/OrgUploadsContextController";
import {
  type OrgUploadCancelRemoveEventDetail,
  type OrgUploadEventDetail,
} from "@/context/org-uploads/types";
import { viewStateContext, type ViewStateContext } from "@/context/view-state";
import { ClipboardController } from "@/controllers/clipboard";
import PollTask from "@/controllers/poll";
import { SearchParamsValue } from "@/controllers/searchParamsValue";
import type { BtrixRequestOrgUpdate } from "@/events/btrix-request-org-update";
import type { CollectionPageHeader } from "@/features/collections/collection-page-header";
import { DEFAULT_THUMBNAIL } from "@/features/collections/collection-thumbnail";
import { collectionRwpContext } from "@/features/collections/context/collection-rwp";
import { injectRwpStyles } from "@/features/collections/helpers/injectRwpStyles";
import { collectionShareLink } from "@/features/collections/helpers/share-link";
import { SelectCollectionAccess } from "@/features/collections/select-collection-access";
import { createIndexDialog } from "@/features/collections/templates/create-index-dialog";
import { deleteIndexDialog } from "@/features/collections/templates/delete-index-dialog";
import { purgeIndexDialog } from "@/features/collections/templates/purge-index-dialog";
import { rwpSkeleton } from "@/features/collections/templates/rwp-skeleton";
import {
  metadataColumn,
  metadataItemWithCollection,
} from "@/layouts/collections/metadataColumn";
import { emptyMessage } from "@/layouts/emptyMessage";
import { pageNav, type Breadcrumb } from "@/layouts/pageHeader";
import { panelBody, panelHeader } from "@/layouts/panel";
import { updatingOverlay } from "@/layouts/updatingOverlay";
import { OrgTab } from "@/routes";
import { getIndexErrorMessage } from "@/strings/collections/index-error";
import { AnalyticsTrackEvent } from "@/trackEvents";
import {
  type APIPaginatedList,
  type APIPaginationQuery,
  type APISortQuery,
} from "@/types/api";
import {
  collectionSchema,
  type Collection,
  type PublicCollection,
} from "@/types/collection";
import type {
  ArchivedItem,
  Crawl,
  ListWorkflow,
  Upload,
} from "@/types/crawler";
import type { CrawlState } from "@/types/crawlState";
import type { DedupeIndexState } from "@/types/dedupe";
import type { PageSnapshot } from "@/types/page";
import { SortDirection } from "@/types/utils";
import { EnableDedupeMethod, FeatureName, track } from "@/utils/analytics";
import { isApiError } from "@/utils/api";
import { settingsForDuplicate } from "@/utils/crawl-workflows/settingsForDuplicate";
import { isActive, isCrawlReplay, renderName } from "@/utils/crawler";
import { indexAvailable, indexInUse, indexUpdating } from "@/utils/dedupe";
import { isNotEqual } from "@/utils/is-not-equal";
import { isArchivingDisabled } from "@/utils/orgs";
import { pluralOf } from "@/utils/pluralize";
import { formatRwpTimestamp } from "@/utils/replay";
import { tw } from "@/utils/tailwind";
import type { SectionsEnum } from "@/utils/workflow";

import "@/features/collections/collection-page-header";

const INITIAL_ITEMS_PAGE_SIZE = 20;
const POLL_INTERVAL_SECONDS = 10;
const POLL_INTERVAL_ACTIVE_SECONDS = 1;

@customElement("btrix-collection-detail")
@localized()
export class CollectionDetail extends BtrixElement {
  @property({ type: String })
  collectionId!: string;

  @property({ type: String })
  collectionTab: Tab | null = Tab.Replay;

  @state({ hasChanged: isNotEqual })
  private collection?: Collection;

  @state()
  private openDialogName?: Dialog;

  @state()
  private itemToRemove?: ArchivedItem;

  @state()
  private isEditingDescription = false;

  @state()
  private isRwpLoaded = false;

  @state()
  private rwpDoFullReload = false;

  @state()
  private replayCurrentView?: { url: string; ts?: string };

  @state()
  private archivedItemsPagination: APIPaginationQuery = {
    page: parsePage(new URLSearchParams(location.search).get("itemsPage")),
    pageSize: INITIAL_ITEMS_PAGE_SIZE,
  };

  @state({ hasChanged: isNotEqual })
  private uploadIds = new Set<string>();

  @consume({ context: viewStateContext })
  viewState?: ViewStateContext;

  @provide({ context: collectionRwpContext })
  @state()
  private replayEmbed?: ReplayWebPage | null;

  @query("btrix-collection-page-header")
  private readonly pageHeader?: CollectionPageHeader | null;

  @query("btrix-markdown-editor")
  private readonly descriptionEditor?: MarkdownEditor | null;

  readonly #orgUploads = new ContextConsumer(this, {
    context: orgUploadsContext,
    subscribe: true,
    callback: async (value) => {
      const { uploaded, canceled } =
        OrgUploadsContextController.uploadsByStatus(value);

      const uploadedIds = new Set(uploaded.map(({ uploadId }) => uploadId));
      const canceledIds = new Set(canceled.map(({ uploadId }) => uploadId));
      const finished = this.uploadIds.intersection(uploadedIds);

      this.uploadIds = this.uploadIds
        .difference(uploadedIds)
        .difference(canceledIds);

      if (finished.size) {
        await this.archivedItemsPoll.run();
        await this.archivedItemsPoll.taskComplete;

        // Close upload notification
        if (this.collectionTab === Tab.Items) {
          this.dispatchEvent(
            new CustomEvent<OrgUploadCancelRemoveEventDetail>(
              "btrix-org-upload-remove",
              {
                detail: { uploadIds: Array.from(finished) },
                bubbles: true,
                composed: true,
              },
            ),
          );
        }
      }
    },
  });

  // TODO See if API can return workflow count in org metrics
  private readonly workflowCountTask = new Task(this, {
    task: async ([collectionId], { signal }) => {
      if (!collectionId) return;

      const query = queryString.stringify({
        pageSize: 1,
      });
      const { total } = await this.api.fetch<APIPaginatedList<ListWorkflow>>(
        `/orgs/${this.orgId}/crawlconfigs?${query}`,
        { signal },
      );

      return total;
    },
    args: () => [this.collectionId] as const,
  });

  private readonly archivedItemsPoll = new PollTask(this, {
    task: async ([collectionId, pagination], { signal }) => {
      if (!collectionId) return;

      const data = await this.getArchivedItems(pagination, signal);

      // Poll only when an upload is in progress
      if (data.items.some(isActive)) {
        if (this.archivedItemsPoll.paused) {
          this.archivedItemsPoll.resume();
        }
      } else {
        this.archivedItemsPoll.pause();
      }

      return data;
    },
    args: () => [this.collectionId, this.archivedItemsPagination] as const,
    argsEqual: deepArrayEquals,
    timeoutSeconds: POLL_INTERVAL_SECONDS,
  });

  private timerId?: number;

  private readonly editing =
    new SearchParamsValue<EditingSearchParamValue | null>(
      this,
      (value, params) => {
        if (value === EditingSearchParamValue.Items) {
          params.set(CollectionSearchParam.Editing, value);
        } else {
          params.delete(CollectionSearchParam.Editing);
        }
        return params;
      },
      (params) => {
        return params.get(CollectionSearchParam.Editing) ===
          EditingSearchParamValue.Items
          ? EditingSearchParamValue.Items
          : null;
      },
    );

  private readonly tabLabels: Record<
    Tab,
    { icon: { name: string; library: string }; text: string; beta?: boolean }
  > = {
    [Tab.Replay]: {
      icon: { name: "collection-play", library: "default" },
      text: msg("Browse Collection"),
    },
    [Tab.Items]: {
      icon: { name: "list-ul", library: "default" },
      text: msg("Archived Items"),
    },
    [Tab.About]: {
      icon: { name: "info-square-fill", library: "default" },
      text: msg("About"),
    },
    [Tab.Deduplication]: {
      icon: { name: "stack", library: "default" },
      text: msg("Deduplication"),
      beta: true,
    },
  };

  /**
   * Whether there are archived items or workflows for users to select
   * in the "Configure Items" dialog
   */
  private get canSelectItems() {
    if (this.org?.bytesStoredFinishedCrawls || this.org?.bytesStoredUploads) {
      return Promise.resolve(true);
    }

    return Promise.all([
      this.workflowCountTask.taskComplete,
      this.archivedItemsPoll.taskComplete,
    ]).then(([workflowTotal, archivedItems]) =>
      Boolean(
        (workflowTotal && workflowTotal > 0) ||
        (archivedItems?.total && archivedItems.total > 0),
      ),
    );
  }

  private get shareLink() {
    return collectionShareLink(
      this.collection,
      this.orgSlugState,
      this.viewState?.params.slug || "",
    );
  }

  private get isCrawler() {
    return this.appState.isCrawler;
  }

  /**
   * Get page ID from URL and timestamp
   */
  private readonly replayCurrentPage = new Task(this, {
    task: async ([replayCurrentView], { signal }) => {
      if (!replayCurrentView) return;

      const { url, ts } = replayCurrentView;
      const { items } = await this.getPages(
        { url, sortBy: "ts", sortDirection: SortDirection.Descending },
        signal,
      );
      let page: PageSnapshot | undefined = items[0];

      if (ts) {
        page = items.find((page) => formatRwpTimestamp(page.ts) === ts);
      }

      return page || null;
    },
    args: () => [this.replayCurrentView] as const,
  });

  /**
   * Revert thumbnail change
   */
  private readonly revertThumbnailTask = new Task(this, {
    task: async ([oldThumbnail, oldDefaultThumbnailName], { signal }) => {
      try {
        if (oldDefaultThumbnailName) {
          await this.updateThumbnail(
            {
              defaultThumbnailName: oldDefaultThumbnailName,
            },
            signal,
          );
        } else {
          if (oldThumbnail) {
            this.notify.toast({
              message: msg("Reverting thumbnail..."),
              variant: "info",
              icon: "info-circle",
              id: "update",
            });

            await this.uploadThumbnail(
              {
                url: oldThumbnail.url,
                timestamp: oldThumbnail.urlTs,
                pageId: oldThumbnail.urlPageId,
              },
              signal,
            );
          }
          await this.updateThumbnail(
            {
              defaultThumbnailName: oldThumbnail ? null : DEFAULT_THUMBNAIL,
            },
            signal,
          );
        }

        this.notify.toast({
          message: msg("Thumbnail updated."),
          variant: "success",
          icon: "check2-circle",
          id: "update",
        });

        await this.fetchCollection();
      } catch {
        this.notify.toast({
          message: msg("Sorry, couldn’t revert thumbnail at this time."),
          variant: "danger",
          icon: "exclamation-octagon",
          id: "update",
        });
      }
    },
    args: () =>
      [undefined, undefined] as readonly [
        Collection["thumbnailSource"] | undefined,
        Collection["defaultThumbnailName"] | undefined,
      ],
    autoRun: false,
  });

  /**
   * Update Replay/collection initial view
   */
  private readonly updateHomepageTask = new Task(this, {
    task: async ([page], { signal }) => {
      this.revertThumbnailTask.abort();

      try {
        const oldThumbnail = this.collection?.thumbnailSource;
        const oldDefaultThumbnailName = this.collection?.defaultThumbnailName;
        let thumbnailUpdated = false;

        await this.updateHomepage({ pageId: page?.id ?? null }, signal);

        if (page) {
          this.notify.toast({
            message: msg("Updating homepage..."),
            variant: "info",
            icon: "info-circle",
            id: "update",
            duration: Infinity,
          });

          try {
            await this.uploadThumbnail(
              { url: page.url, timestamp: page.ts, pageId: page.id },
              signal,
            );
            await this.updateThumbnail({ defaultThumbnailName: null }, signal);

            thumbnailUpdated = true;
          } catch (err) {
            console.debug(err);
          }
        }

        // Optimistic update
        if (this.collection) {
          this.collection = {
            ...this.collection,
            homeUrl: page?.url || null,
            homeUrlTs: page?.ts || null,
            homeUrlPageId: null,
          };
        }

        if (thumbnailUpdated) {
          const undo = () =>
            void this.revertThumbnailTask.run([
              oldThumbnail,
              oldDefaultThumbnailName,
            ]);
          const undoButton = html`<button
            class="font-semibold text-primary-500 underline hover:text-primary-600 hover:no-underline"
            @click=${undo}
          >
            ${msg("Undo")}
          </button>`;
          this.notify.toast({
            title: msg("Homepage updated"),
            message: html`${msg("Thumbnail updated to match.")} ${undoButton}`,
            variant: "success",
            icon: "check2-circle",
            duration: 10000,
            id: "update",
          });
        } else {
          this.notify.toast({
            message: msg("Homepage updated."),
            variant: "success",
            icon: "check2-circle",
            id: "update",
          });
        }

        await this.fetchCollection();
      } catch (err) {
        if (isApiError(err) && err.details === "invalid_collection_page") {
          this.notify.toast({
            message: msg("Please choose another homepage."),
            variant: "warning",
            icon: "exclamation-triangle",
            id: "update",
          });
        } else {
          console.debug(err);

          this.notify.toast({
            message: msg("Sorry, couldn’t update homepage at this time."),
            variant: "danger",
            icon: "exclamation-octagon",
            id: "update",
          });
        }
      }
    },
    args: () => [undefined] as readonly [PageSnapshot | undefined],
    autoRun: false,
  });

  disconnectedCallback(): void {
    window.clearTimeout(this.timerId);
    super.disconnectedCallback();
  }

  protected async willUpdate(
    changedProperties: PropertyValues<this> & Map<string, unknown>,
  ) {
    if (changedProperties.has("collectionId")) {
      this.replayEmbed = undefined;
      void this.fetchCollection();
    }
    if (changedProperties.has("collectionTab")) {
      if (this.collectionTab === null) {
        this.collectionTab = Tab.Replay;
      }

      if (this.collectionTab === Tab.Deduplication) {
        // Get latest stats
        void this.fetchCollection();
      }
    }
  }

  protected async updated(
    changedProperties: PropertyValues<this> & Map<string, unknown>,
  ) {
    if (
      changedProperties.has("isEditingDescription") &&
      this.isEditingDescription
    ) {
      if (this.descriptionEditor) {
        // FIXME Focus on editor ready instead of timeout
        window.setTimeout(() => {
          this.descriptionEditor && void this.descriptionEditor.focus();
        }, 200);
      }
    }

    if (changedProperties.has("collection") && this.collection) {
      const prevCollection = changedProperties.get("collection");

      if (
        prevCollection &&
        (prevCollection as Collection).modified !== this.collection.modified
      ) {
        void this.refreshReplay();
      }
    }
  }

  render() {
    const collection_name = html`<strong class="font-semibold"
      >${this.collection?.name}</strong
    >`;

    return html`
      <div class="mb-7">${this.renderBreadcrumbs()}</div>

      <btrix-collection-page-header
        context="private"
        ?canEdit=${this.appState.isCrawler}
        ?loading=${!this.collection}
        collectionId=${this.collectionId}
        collectionName=${ifDefined(this.collection?.name)}
        slug=${ifDefined(this.collection?.slug)}
        caption=${ifDefined(this.collection?.caption ?? undefined)}
        access=${ifDefined(this.collection?.access)}
        collectionSize=${ifDefined(this.collection?.totalSize)}
        homeUrl=${ifDefined(this.collection?.homeUrl || undefined)}
        homeUrlTs=${ifDefined(this.collection?.homeUrlTs || undefined)}
        thumbnailName=${ifDefined(
          this.collection?.defaultThumbnailName || undefined,
        )}
        thumbnailPath=${ifDefined(this.collection?.thumbnail?.path)}
        .thumbnailSource=${this.collection?.thumbnailSource}
        pageCount=${ifDefined(this.collection?.pageCount)}
        ?allowPublicDownload=${this.collection?.allowPublicDownload}
        @btrix-collection-saved=${(e: CollectionSavedEvent) => {
          e.stopPropagation();

          if (this.collection) {
            this.collection = {
              ...this.collection,
              ...e.detail,
            };
          }

          void this.fetchCollection();
        }}
      >
        <div slot="actions" class="contents">${this.renderActions()}</div>
      </btrix-collection-page-header>

      <div
        class="relative mt-4 rounded-lg border bg-white px-4 py-2"
        aria-busy="${
          // TODO Switch to task and use task status
          this.collection === undefined || this.collection.runningUpdatesCount
        }"
      >
        ${this.renderInfoBar()}
      </div>
      <div class="flex flex-wrap items-center justify-between gap-y-2 py-3">
        ${this.renderTabs()}
        ${when(this.isCrawler, () =>
          choose(this.collectionTab, [
            [
              Tab.Replay,
              () =>
                this.collection?.crawlCount
                  ? html`
                      <sl-button-group label=${msg("Replay Toolbar")}>
                        <sl-tooltip
                          content=${msg("Go to Homepage")}
                          placement="left"
                          hoist
                        >
                          <sl-button
                            size="small"
                            ?disabled=${!this.replayEmbed ||
                            this.updateHomepageTask.status ===
                              TaskStatus.PENDING}
                            @click=${this.goToHomepage}
                          >
                            <sl-icon slot="prefix" name="house"></sl-icon>
                          </sl-button>
                        </sl-tooltip>
                        <sl-dropdown placement="bottom-end" distance="4" hoist>
                          <sl-button slot="trigger" size="small" caret>
                            ${msg("Set Homepage")}</sl-button
                          >
                          <sl-menu>
                            <sl-menu-item
                              ?disabled=${!this.replayCurrentPage.value}
                              @click=${() => {
                                if (this.replayCurrentPage.value) {
                                  void this.updateHomepageTask.run([
                                    this.replayCurrentPage.value,
                                  ]);
                                }
                              }}
                            >
                              <sl-icon
                                slot="prefix"
                                name="file-earmark-richtext"
                              ></sl-icon>
                              ${msg("Current Page")}
                            </sl-menu-item>
                            <sl-menu-item
                              @click=${() => void this.updateHomepageTask.run()}
                            >
                              <sl-icon slot="prefix" name="list-ul"></sl-icon>
                              ${msg("Page List")}
                            </sl-menu-item>
                          </sl-menu>
                        </sl-dropdown>
                      </sl-button-group>
                    `
                  : nothing,
            ],
            [
              Tab.Items,
              () =>
                this.archivedItemsPoll.value?.total
                  ? html`<div class="flex gap-2">
                      <sl-tooltip content=${msg("Import Item")} hoist>
                        <sl-icon-button
                          label=${msg("Upload")}
                          name="upload"
                          ?disabled=${!this.collection ||
                          isArchivingDisabled(this.org)}
                          @click=${() => {
                            this.openDialogName = "uploadItem";

                            track(AnalyticsTrackEvent.ClickCreateNew, {
                              feature_name: FeatureName.upload,
                            });
                          }}
                        ></sl-icon-button>
                      </sl-tooltip>
                      <sl-button
                        size="small"
                        ?disabled=${!this.collection}
                        @click=${() =>
                          this.editing.setValue(EditingSearchParamValue.Items)}
                      >
                        <sl-icon slot="prefix" name="ui-checks"></sl-icon>
                        ${msg("Configure Items")}
                      </sl-button>
                    </div> `
                  : nothing,
            ],
          ]),
        )}
      </div>

      <section
        class=${clsx(
          tw`relative`,
          this.collectionTab === Tab.Replay
            ? tw`overflow-hidden rounded-lg`
            : // Always render replay to keep reference for thumbnails and reload
              tw`offscreen`,
        )}
      >
        ${this.guardedRenderReplay()}
      </section>

      ${choose(this.collectionTab, [
        [Tab.Items, this.renderArchivedItems],
        [Tab.About, () => this.renderAbout()],
        [
          Tab.Deduplication,
          () =>
            when(
              this.featureFlags.has("dedupeEnabled"),
              () =>
                html`<btrix-collection-detail-dedupe
                  .collectionId=${this.collectionId}
                  .collection=${this.collection}
                  @btrix-open-dialog=${(
                    e: CustomEvent<OpenDialogEventDetail>,
                  ) => {
                    if (e.detail === "editItems") {
                      this.editing.setValue(EditingSearchParamValue.Items);
                    } else {
                      this.openDialogName = e.detail;
                    }
                  }}
                  @btrix-request-update=${() => void this.fetchCollection()}
                >
                  ${when(
                    this.appState.isAdmin,
                    () =>
                      html`<btrix-overflow-dropdown
                        slot="actions"
                        placement="bottom-end"
                      >
                        <sl-menu>${this.renderDedupeMenuItems()}</sl-menu>
                      </btrix-overflow-dropdown>`,
                  )}
                </btrix-collection-detail-dedupe>`,
            ),
        ],
      ])}

      <btrix-dialog
        .label=${msg("Remove Dependency from Collection?")}
        .open=${this.openDialogName === "removeItem"}
        @sl-hide=${() => (this.openDialogName = undefined)}
        @sl-after-hide=${() => (this.itemToRemove = undefined)}
      >
        ${when(this.itemToRemove, (item) => {
          const archived_item_name = html`<strong class="font-semibold"
            >${renderName(item)}</strong
          >`;
          const dependenciesCount =
            isCrawlReplay(item) && item.requiredByCrawls.length;

          return html`
            <p>
              ${msg(
                html`Are you sure you want to remove ${archived_item_name} from
                this collection?`,
              )}
            </p>
            ${when(dependenciesCount, (count) => {
              const number_of_items = this.localize.number(count);
              const plural_of_items = pluralOf("items", count);

              return html`
                <p class="my-2">
                  ${msg(
                    str`${number_of_items} ${plural_of_items} depend on this
                    item.`,
                  )}
                </p>
              `;
            })}
            <p class="mt-2">
              ${msg(
                "Removing this item may result in incomplete replay and downloads until dependent URLs are crawled again.",
              )}
            </p>
          `;
        })}

        <div slot="footer" class="flex justify-between">
          <sl-button
            size="small"
            @click=${() => (this.openDialogName = undefined)}
            >${msg("Cancel")}</sl-button
          >
          <sl-button
            size="small"
            variant="danger"
            @click=${async () => {
              if (this.itemToRemove) {
                await this.removeArchivedItem(this.itemToRemove.id);
              }

              this.openDialogName = undefined;
            }}
            >${msg("Remove Item")}</sl-button
          >
        </div>
      </btrix-dialog>

      <btrix-dialog
        .label=${this.collection?.indexStats
          ? msg("Deletion Not Allowed")
          : msg("Delete Collection?")}
        .open=${this.openDialogName === "delete"}
        @sl-hide=${() => (this.openDialogName = undefined)}
      >
        ${when(this.collection, (col) =>
          col.indexStats
            ? html`${msg(
                  html`${collection_name} cannot be deleted because it is being
                  used as a deduplication source.`,
                )}
                ${this.appState.isAdmin
                  ? msg(
                      "To delete this collection, delete the deduplication index first.",
                    )
                  : nothing}
                <div slot="footer" class="flex justify-end">
                  <sl-button
                    size="small"
                    @click=${() => {
                      this.openDialogName = undefined;
                    }}
                    >${msg("Close")}</sl-button
                  >
                </div>`
            : html`${msg(
                  html`Are you sure you want to delete ${collection_name}?`,
                )}
                <div slot="footer" class="flex justify-between">
                  <sl-button
                    size="small"
                    @click=${() => (this.openDialogName = undefined)}
                    >${msg("Cancel")}</sl-button
                  >
                  <sl-button
                    size="small"
                    variant="danger"
                    @click=${async () => {
                      await this.deleteCollection();
                      this.openDialogName = undefined;
                    }}
                    >${msg("Delete Collection")}</sl-button
                  >
                </div>`,
        )}
      </btrix-dialog>
      <btrix-collection-items-dialog
        collectionId=${this.collectionId}
        collectionName=${this.collection?.name || ""}
        ?isCrawler=${this.isCrawler}
        ?open=${Boolean(
          this.editing.value === EditingSearchParamValue.Items &&
          this.collection,
        )}
        @sl-hide=${() => this.editing.setValue(null)}
        @sl-after-hide=${() => void this.workflowCountTask.run()}
        @btrix-collection-saved=${async () => {
          void this.archivedItemsPoll.run();
          await this.fetchCollection();
          await this.updateComplete;

          this.pageHeader?.refresh();
        }}
      >
      </btrix-collection-items-dialog>

      <btrix-collection-edit-dialog
        .collection=${this.collection}
        ?open=${this.openDialogName === "edit"}
        @sl-hide=${() => (this.openDialogName = undefined)}
        @btrix-collection-saved=${() => {
          // TODO maybe we can return the updated collection from the update endpoint, and avoid an extra fetch?
          void this.fetchCollection();
        }}
        @btrix-change=${() => {
          void this.fetchCollection();
        }}
      ></btrix-collection-edit-dialog>

      ${when(
        this.collection,
        (collection) => html`
          <btrix-file-uploader
            .collection=${collection}
            ?open=${this.openDialogName === "uploadItem"}
            @btrix-org-upload=${(e: CustomEvent<OrgUploadEventDetail>) => {
              const { uploadId } = e.detail;

              if (uploadId) {
                this.uploadIds.add(uploadId);
              } else {
                console.debug("no uploadId");
              }
            }}
            @sl-after-hide=${(e: CustomEvent) => {
              e.stopPropagation();
              this.openDialogName = undefined;
            }}
          ></btrix-file-uploader>
        `,
      )}
      ${createIndexDialog({
        open: this.openDialogName === "createIndex",
        collection: this.collection,
        hide: () => (this.openDialogName = undefined),
        confirm: async () => this.createIndex(),
      })}
      ${purgeIndexDialog({
        open: this.openDialogName === "purgeIndex",
        collection: this.collection,
        hide: () => (this.openDialogName = undefined),
        confirm: async () => this.purgeIndex(),
      })}
      ${deleteIndexDialog({
        open: this.openDialogName === "deleteIndex",
        collection: this.collection,
        hide: () => (this.openDialogName = undefined),
        confirm: async (args) => this.deleteIndex(args),
      })}
    `;
  }

  private readonly renderActions = () => {
    const authToken = this.authState?.headers.Authorization.split(" ")[1];
    const showShare = this.collection?.crawlCount;

    return html`
      ${showShare
        ? html`<btrix-popover placement="bottom">
            ${when(
              this.collection,
              (collection) => html`
                <div slot="content">
                  <div class="text-sm font-semibold">
                    ${SelectCollectionAccess.Options[collection.access].label}
                  </div>
                  <p>
                    ${SelectCollectionAccess.Options[collection.access].detail}
                  </p>
                </div>
              `,
            )}
            <sl-button
              size="small"
              variant=${this.collection?.crawlCount ? "primary" : "default"}
              @click=${() => {
                this.openDialogName = "edit";
              }}
            >
              <sl-icon
                slot="prefix"
                name=${this.collection
                  ? SelectCollectionAccess.Options[this.collection.access].icon
                  : ""}
              ></sl-icon>
              ${msg("Share")}
            </sl-button>
          </btrix-popover>`
        : nothing}
      <sl-dropdown distance="4" placement="bottom-end" hoist>
        ${when(
          this.collection,
          () =>
            html`<sl-button slot="trigger" size="small" caret>
              ${showShare
                ? html`<sl-icon
                    name="three-dots"
                    label=${msg("More Actions")}
                  ></sl-icon>`
                : msg("Actions")}
            </sl-button>`,
          () =>
            html`<sl-skeleton slot="trigger" class="h-8 w-20"></sl-skeleton>`,
        )}
        <sl-menu>
          ${showShare
            ? nothing
            : html`<sl-menu-item
                @click=${() => {
                  this.openDialogName = "edit";
                }}
              >
                <sl-icon name="box-arrow-up" slot="prefix"></sl-icon>
                ${msg("Share Collection")}
              </sl-menu-item>`}
          <sl-menu-item
            @click=${async () => {
              this.navigate.to(
                `${this.navigate.orgBasePath}/collections/view/${this.collectionId}/${Tab.About}`,
              );
              this.isEditingDescription = true;
              await this.updateComplete;
              await this.descriptionEditor?.updateComplete;
              void this.descriptionEditor?.focus();
            }}
          >
            <sl-icon name="pencil" slot="prefix"></sl-icon>
            ${msg("Edit Description")}
          </sl-menu-item>
          <sl-menu-item
            @click=${() => this.editing.setValue(EditingSearchParamValue.Items)}
          >
            <sl-icon name="ui-checks" slot="prefix"></sl-icon>
            ${msg("Configure Items")}
          </sl-menu-item>

          ${when(this.featureFlags.has("dedupeEnabled"), () =>
            this.appState.isAdmin
              ? html`<sl-menu-item>
                  <sl-icon name="stack" slot="prefix"></sl-icon>
                  ${msg("Deduplication Settings")}
                  <sl-menu slot="submenu">
                    ${this.renderDedupeMenuItems()}
                  </sl-menu>
                </sl-menu-item>`
              : when(
                  this.isCrawler &&
                    this.collection &&
                    !this.collection.indexStats,
                  () =>
                    html`<sl-menu-item
                      class="menu-item-success"
                      @click=${() => (this.openDialogName = "createIndex")}
                    >
                      <sl-icon slot="prefix" name="table"></sl-icon>
                      ${msg("Create Index")}
                    </sl-menu-item>`,
                ),
          )}

          <sl-divider></sl-divider>
          ${when(
            this.collection?.totalSize,
            (size) => html`
              <btrix-menu-item-link
                href=${`/api/orgs/${this.orgId}/collections/${this.collectionId}/download?auth_bearer=${authToken}`}
                download
                ?disabled=${!this.collection?.totalSize}
              >
                <sl-icon name="cloud-download" slot="prefix"></sl-icon>
                ${msg("Download Collection")}
                <btrix-badge slot="suffix"
                  >${this.localize.bytes(size)}</btrix-badge
                >
              </btrix-menu-item-link>
              <sl-divider></sl-divider>
            `,
          )}
          <sl-menu-item
            @click=${() =>
              ClipboardController.copyToClipboard(
                this.collection?.id ?? this.collectionId,
              )}
          >
            <sl-icon name="copy" slot="prefix"></sl-icon>
            ${msg("Copy Collection ID")}
          </sl-menu-item>
          <sl-divider></sl-divider>
          <sl-menu-item class="menu-item-danger" @click=${this.confirmDelete}>
            <sl-icon name="trash3" slot="prefix"></sl-icon>
            ${msg("Delete Collection")}
          </sl-menu-item>
        </sl-menu>
      </sl-dropdown>
    `;
  };

  private async refreshReplay() {
    if (this.replayEmbed) {
      try {
        await this.replayEmbed.fullReload();
      } catch (e) {
        console.warn("Full reload not available in RWP");
      }
    } else {
      this.rwpDoFullReload = true;
    }
  }

  private readonly renderBreadcrumbs = () => {
    const breadcrumbs: Breadcrumb[] = [
      {
        href: `${this.navigate.orgBasePath}/collections`,
        content: msg("Collections"),
      },
      {
        content: this.collection?.name,
      },
    ];

    return pageNav(breadcrumbs);
  };

  private readonly renderTabs = () => {
    let tabs = Object.values(Tab);

    if (this.featureFlags.excludes("dedupeEnabled")) {
      tabs = tabs.filter((tab) => tab !== Tab.Deduplication);
    }

    return html`
      <btrix-overflow-scroll
        class="-mx-3 -my-2 max-w-[calc(100%+theme(spacing.6))] part-[content]:px-3 part-[content]:py-2"
      >
        <nav class="flex min-w-max gap-2">
          ${tabs.map((tabName) => {
            const isSelected = tabName === this.collectionTab;
            const tab = this.tabLabels[tabName];

            return html`
              <btrix-navigation-button
                .active=${isSelected}
                aria-selected="${isSelected}"
                href=${`${this.navigate.orgBasePath}/collections/view/${this.collectionId}/${tabName}`}
                @click=${this.navigate.link}
              >
                <sl-icon
                  name=${tab.icon.name}
                  library=${tab.icon.library}
                ></sl-icon>
                ${tab.text}
                ${when(
                  tab.beta,
                  () => html`<btrix-beta-badge></btrix-beta-badge>`,
                )}
              </btrix-navigation-button>
            `;
          })}
        </nav>
      </btrix-overflow-scroll>
    `;
  };

  private renderDedupeMenuItems() {
    if (!this.collection) return;

    if (this.collection.indexStats) {
      const purgeMenuItem = (indexState: DedupeIndexState) => {
        const available = indexAvailable(indexState);
        const pending = indexInUse(indexState) || indexUpdating(indexState);

        return html`
          <sl-menu-item
            class="menu-item-warning"
            ?disabled=${!available}
            title=${ifDefined(
              pending ? msg("Please wait for pending update") : undefined,
            )}
            @click=${() => (this.openDialogName = "purgeIndex")}
          >
            ${pending
              ? html`<sl-spinner slot="prefix"></sl-spinner>`
              : html`<sl-icon slot="prefix" name="trash2"></sl-icon>`}
            ${msg("Purge Index")}
          </sl-menu-item>
        `;
      };
      return html`${when(
          this.collection.indexStats.removedCrawls &&
            this.collection.indexState,
          purgeMenuItem,
        )}
        <sl-menu-item
          class="menu-item-danger"
          @click=${() => (this.openDialogName = "deleteIndex")}
        >
          <sl-icon slot="prefix" name="trash3"></sl-icon>
          ${msg("Delete Index")}
        </sl-menu-item>`;
    }

    return html`<sl-menu-item
      class="menu-item-success"
      @click=${() => (this.openDialogName = "createIndex")}
    >
      <sl-icon slot="prefix" name="table"></sl-icon>
      ${msg("Create Index")}
    </sl-menu-item>`;
  }

  private renderInfoBar() {
    if (!this.collection) {
      return html`<div class="h-14">
        <span class="sr-only">${msg("Loading details")}</span>
      </div>`;
    }

    const createdDate =
      this.collection.created &&
      (!this.collection.modified ||
        this.collection.created === this.collection.modified)
        ? this.collection.created
        : null;

    return html`
      <btrix-desc-list horizontal>
        ${this.renderDetailItem(
          msg("Archived Items"),
          (col) =>
            `${this.localize.number(col.crawlCount)} ${pluralOf("items", col.crawlCount)}`,
        )}
        ${this.renderDetailItem(
          msg("Total Pages"),
          (col) =>
            `${this.localize.number(col.pageCount, { notation: "compact" })} ${pluralOf("pages", col.pageCount)}`,
        )}
        ${this.renderDetailItem(
          msg("Total Size"),
          (col) => html` ${this.localize.bytes(col.totalSize)} `,
        )}
        ${createdDate
          ? this.renderDetailItem(msg("Created"), () =>
              this.localize.relativeDate(createdDate),
            )
          : this.renderDetailItem(msg("Last Modified"), (col) =>
              col.modified ? this.localize.relativeDate(col.modified) : "",
            )}
        ${this.collection.runningUpdatesCount
          ? updatingOverlay({ class: "rounded-lg" })
          : nothing}
      </btrix-desc-list>
    `;
  }

  private renderDetailItem(
    label: string | TemplateResult,
    renderContent: (
      collection: Collection | PublicCollection,
    ) => TemplateResult | string,
  ) {
    return metadataItemWithCollection(this.collection)({
      label,
      render: renderContent,
    });
  }

  private renderAbout() {
    const metadata = metadataColumn(this.collection);

    return html`
      <div class="grid grid-cols-7 gap-7">
        <section
          class="col-span-full flex flex-col leading-relaxed lg:col-span-5"
        >
          <header class="flex items-center justify-between">
            ${panelHeader({
              heading: msg("Description"),
            })}
            ${this.isEditingDescription
              ? html`
                  <btrix-popover placement="right-start">
                    <div slot="content">
                      <p class="mb-3">
                        ${msg(
                          html`Describe your collection in long-form rich text
                            (e.g. <strong>bold</strong> and
                            <em>italicized</em> text.)`,
                        )}
                      </p>
                      <p>
                        ${msg(
                          html`If this collection is shareable, this will appear
                          in the “About This Collection” section of the shared
                          collection.`,
                        )}
                      </p>
                    </div>
                    <div class="flex items-center gap-1.5 text-neutral-500">
                      ${msg("Help")}
                      <sl-icon
                        name="question-circle"
                        class="size-4 text-base"
                      ></sl-icon>
                    </div>
                  </btrix-popover>
                `
              : this.isCrawler
                ? html`<sl-tooltip content=${msg("Edit Description")} hoist>
                    <sl-icon-button
                      class="text-base"
                      name="pencil"
                      @click=${() => (this.isEditingDescription = true)}
                    >
                    </sl-icon-button>
                  </sl-tooltip>`
                : nothing}
          </header>
          ${when(
            this.collection,
            (collection) =>
              this.isEditingDescription
                ? this.renderDescriptionForm()
                : html`
                    <div
                      class=${clsx(
                        tw`flex-1 rounded-lg border p-3 lg:p-6`,
                        !collection.description &&
                          tw`flex flex-col items-center justify-center`,
                      )}
                    >
                      ${collection.description
                        ? html`
                            <btrix-markdown-viewer
                              value=${collection.description}
                            ></btrix-markdown-viewer>
                          `
                        : html`
                            <div class="text-center text-neutral-500">
                              <p class="mb-3 max-w-prose">
                                ${msg("No description provided.")}
                              </p>
                              ${when(
                                this.isCrawler,
                                () => html`
                                  <sl-button
                                    size="small"
                                    @click=${() =>
                                      (this.isEditingDescription = true)}
                                    ?disabled=${!this.collection}
                                  >
                                    <sl-icon
                                      name="pencil"
                                      slot="prefix"
                                    ></sl-icon>
                                    ${msg("Add Description")}
                                  </sl-button>
                                `,
                              )}
                            </div>
                          `}
                    </div>
                  `,
            this.renderSpinner,
          )}
        </section>
        <section class="col-span-full flex-1 lg:col-span-2">
          ${panelHeader({
            heading: msg("Details"),
          })}
          <div>${metadata}</div>
        </section>
      </div>
    `;
  }

  private renderDescriptionForm() {
    if (!this.collection) return;

    return html`
      <btrix-markdown-editor
        class="flex-1"
        initialValue=${this.collection.description || ""}
        placeholder=${msg("Tell viewers about this collection")}
        maxlength=${4000}
      ></btrix-markdown-editor>
      <div class="flex-column mt-4 flex justify-between border-t pt-4">
        <sl-button
          size="small"
          @click=${() => (this.isEditingDescription = false)}
        >
          ${msg("Cancel")}
        </sl-button>
        <sl-button
          variant="primary"
          size="small"
          @click=${() => void this.saveDescription()}
          ?disabled=${!this.collection}
        >
          ${msg("Update Description")}
        </sl-button>
      </div>
    `;
  }

  private readonly renderArchivedItems = () => {
    const list = (archivedItems: typeof this.archivedItemsPoll.value) => {
      if (!archivedItems) return;

      const { items, page, total, pageSize } = archivedItems;
      const hasItems = items.length;

      return html`
        <section class="relative">
          ${hasItems
            ? this.renderArchivedItemsList()
            : html`${this.renderEmptyState()}${this.renderImportingOverlay()}`}
        </section>
        ${when(
          hasItems || page > 1,
          () => html`
            <footer class="mt-6 flex justify-center">
              <btrix-pagination
                name="itemsPage"
                page=${page}
                totalCount=${total}
                size=${pageSize}
                @page-change=${async (e: PageChangeEvent) => {
                  this.archivedItemsPagination = {
                    ...this.archivedItemsPagination,
                    page: e.detail.page,
                  };
                  await this.archivedItemsPoll.taskComplete;

                  // Scroll to top of list
                  // TODO once deep-linking is implemented, scroll to top of pushstate
                  this.scrollIntoView({ behavior: "smooth" });
                }}
              ></btrix-pagination>
            </footer>
          `,
        )}
      `;
    };

    const error = () =>
      html` <btrix-alert id="formError" variant="danger">
        ${msg(
          "Something unexpected went wrong while retrieving archived items.",
        )}
      </btrix-alert>`;

    return html`<section>
      ${this.archivedItemsPoll.render({
        complete: list,
        pending: () =>
          this.archivedItemsPoll.value
            ? list(this.archivedItemsPoll.value)
            : this.renderSpinner(),
        error,
      })}
    </section> `;
  };

  private renderArchivedItemsList() {
    const archivedItems = this.archivedItemsPoll.value;

    if (!archivedItems) return;

    return html`
      <btrix-archived-item-list>
        <btrix-table-header-cell slot="actionCell" class="p-0">
          <span class="sr-only">${msg("Row actions")}</span>
        </btrix-table-header-cell>
        ${repeat(archivedItems.items, ({ id }) => id, this.renderArchivedItem)}
      </btrix-archived-item-list>
    `;
  }

  private renderEmptyState() {
    const archivedItems = this.archivedItemsPoll.value;
    const notFound = archivedItems?.page && archivedItems.page > 1;

    return panelBody({
      content: emptyMessage({
        message: notFound
          ? msg("Page not found.")
          : msg("No archived items yet"),
        detail: notFound
          ? undefined
          : msg(
              "Select individual items or automatically add new crawled items.",
            ),
        actions:
          !notFound && this.isCrawler
            ? html`
                ${until(
                  this.canSelectItems.then((canSelect) =>
                    canSelect
                      ? html`<sl-button
                          size="small"
                          variant="primary"
                          ?disabled=${!this.collection}
                          @click=${() =>
                            this.editing.setValue(
                              EditingSearchParamValue.Items,
                            )}
                        >
                          <sl-icon name="ui-checks" slot="prefix"></sl-icon>
                          ${msg("Select Archived Items")}
                        </sl-button>`
                      : html`<sl-button
                          size="small"
                          variant="primary"
                          ?disabled=${!this.collectionId}
                          @click=${this.newWorkflow}
                        >
                          <sl-icon name="plus-lg" slot="prefix"></sl-icon>
                          ${msg("Auto-Add with New Workflow")}
                        </sl-button>`,
                  ),
                  html`<sl-skeleton class="w-[30ch] h-8"></sl-skeleton>`,
                )}
                ${when(
                  !isArchivingDisabled(this.org),
                  () =>
                    html` <sl-button
                      size="small"
                      ?disabled=${!this.collection}
                      @click=${() => {
                        this.openDialogName = "uploadItem";

                        track(AnalyticsTrackEvent.ClickCreateNew, {
                          feature_name: FeatureName.upload,
                        });
                      }}
                    >
                      <sl-icon name="upload" slot="prefix"></sl-icon>
                      ${msg("Import Archived Item")}
                    </sl-button>`,
                )}
              `
            : undefined,
      }),
    });
  }

  private renderImportingOverlay() {
    if (!this.uploadIds.size) return;

    return updatingOverlay({
      message: msg("Importing..."),
      class: tw`rounded-lg`,
    });
  }

  private readonly renderArchivedItem = (
    item: ArchivedItem,
    _idx: number,
  ) => html`
    <btrix-archived-item-list-item
      href=${`${this.navigate.orgBasePath}/${item.type === "crawl" ? `workflows/${item.cid}/crawls` : `items/${item.type}`}/${item.id}?collectionId=${this.collectionId}`}
      .item=${item}
    >
      ${this.isCrawler
        ? html`
            <btrix-table-cell slot="actionCell" class="p-0">
              <btrix-overflow-dropdown
                @click=${(e: MouseEvent) => {
                  // Prevent navigation to detail view
                  e.preventDefault();
                  e.stopImmediatePropagation();
                }}
              >
                <sl-menu>
                  <sl-menu-item
                    style="--sl-color-neutral-700: var(--warning)"
                    @click=${() => {
                      if (item.requiredByCrawls.length) {
                        this.itemToRemove = item;
                        this.openDialogName = "removeItem";
                      } else {
                        void this.removeArchivedItem(item.id);
                      }
                    }}
                  >
                    <sl-icon name="folder-minus" slot="prefix"></sl-icon>
                    ${msg("Remove from Collection")}
                  </sl-menu-item>
                  <sl-divider></sl-divider>
                  <sl-menu-item
                    @click=${() => ClipboardController.copyToClipboard(item.id)}
                  >
                    <sl-icon name="copy" slot="prefix"></sl-icon>
                    ${msg("Copy Item ID")}
                  </sl-menu-item>
                </sl-menu>
              </btrix-overflow-dropdown>
            </btrix-table-cell>
          `
        : nothing}
    </btrix-archived-item-list-item>
  `;

  private readonly guardedRenderReplay = () => {
    const hasItems = this.archivedItemsPoll.value?.total;

    return html`<div class=${clsx(!hasItems && tw`offscreen`)}>
        ${guard([this.collectionId], this.renderReplay)}
      </div>

      ${when(
        this.archivedItemsPoll.value,
        (archivedItems) =>
          archivedItems.total
            ? this.replayEmbed
              ? nothing
              : rwpSkeleton()
            : html`${this.renderEmptyState()}${this.renderImportingOverlay()}`,
        this.renderSpinner,
      )}`;
  };

  private readonly renderReplay = () => {
    const replaySource = `/api/orgs/${this.orgId}/collections/${this.collectionId}/replay.json`;
    const headers = this.authState?.headers;
    const config = JSON.stringify({ headers });

    return html`
      <replay-web-page
        class="h-[--btrix-rwp-height]"
        source=${replaySource}
        config="${config}"
        coll=${this.collectionId}
        url=${this.collection?.homeUrl ||
        /* must be empty string to reset the attribute: */ ""}
        ts=${formatRwpTimestamp(this.collection?.homeUrlTs) ||
        /* must be empty string to reset the attribute: */ ""}
        replayBase="/replay/"
        noSandbox="true"
        noCache="true"
        hideMetadataSidebar
        @rwp-page-loading=${(e: RwpPageLoadingEvent) => {
          if (
            !e.detail.loading &&
            "replayNotFoundError" in e.detail &&
            e.detail.replayNotFoundError
          ) {
            this.replayCurrentView = undefined;
          }
        }}
        @rwp-url-change=${(e: RwpUrlChangeEvent) => {
          if (!this.replayEmbed) {
            this.replayEmbed = e.currentTarget as ReplayWebPage;
            injectRwpStyles(this.replayEmbed);
          }
          if (!this.isRwpLoaded) {
            this.isRwpLoaded = true;
          }
          if (this.rwpDoFullReload) {
            void this.replayEmbed.fullReload();
            this.rwpDoFullReload = false;
          }

          const { url, ts } = e.detail;

          if (
            !(
              "replayNotFoundError" in e.detail && e.detail.replayNotFoundError
            ) &&
            url
          ) {
            this.replayCurrentView = { url, ts };
          }
        }}
      ></replay-web-page>
    `;
  };

  private readonly renderSpinner = () => html`
    <div
      class="flex min-h-full items-center justify-center rounded-lg border py-24 text-3xl"
    >
      <sl-spinner></sl-spinner>
    </div>
  `;

  private readonly newWorkflow = () => {
    this.navigate.to(
      `${this.navigate.orgBasePath}/${OrgTab.Workflows}/new#${"collections" satisfies SectionsEnum}`,
      settingsForDuplicate({
        workflow: {
          autoAddCollections: [this.collectionId],
        },
      }),
    );

    const collection_name = html`<strong class="font-semibold"
      >${this.collection?.name}</strong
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

  /**
   * Navigate RWP to collection home URL.
   */
  private readonly goToHomepage = async () => {
    if (!this.collection) {
      console.debug("no this.collection");
      return;
    }

    if (!this.replayEmbed) {
      console.debug("no this.replayEmbed");
      return;
    }

    this.replayEmbed.mainElement?.navigateReplayTo(
      this.collection.homeUrl || "pages",
      this.collection.homeUrlTs
        ? { ts: formatRwpTimestamp(this.collection.homeUrlTs) || "" }
        : undefined,
    );
  };

  private readonly confirmDelete = () => {
    this.openDialogName = "delete";
  };

  private async deleteCollection(): Promise<void> {
    if (!this.collection) return;

    try {
      const name = this.collection.name;
      const _data: Crawl | Upload = await this.api.fetch(
        `/orgs/${this.orgId}/collections/${this.collection.id}`,
        {
          method: "DELETE",
        },
      );

      this.navigate.to(`${this.navigate.orgBasePath}/collections`);

      this.notify.toast({
        message: msg(html`Deleted <strong>${name}</strong> Collection.`),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });

      // Collection may be used in crawling default, request update
      this.dispatchEvent(
        new CustomEvent<BtrixRequestOrgUpdate["detail"]>(
          "btrix-request-org-update",
          {
            detail: { org: {} },
            bubbles: true,
            composed: true,
          },
        ),
      );
    } catch {
      this.notify.toast({
        message: msg("Sorry, couldn’t delete Collection at this time."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
    }
  }

  private async fetchCollection() {
    try {
      this.collection = await this.getCollection();

      if (this.timerId) window.clearTimeout(this.timerId);
      if (this.collection.runningUpdatesCount > 0) {
        this.timerId = window.setTimeout(() => {
          void this.fetchCollection();
        }, 1000 * POLL_INTERVAL_ACTIVE_SECONDS);
      } else {
        this.timerId = window.setTimeout(() => {
          void this.fetchCollection();
        }, 1000 * POLL_INTERVAL_SECONDS);
      }
    } catch (e) {
      this.notify.toast({
        message: msg("Sorry, couldn’t retrieve Collection at this time."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
      console.error(e);
    }
  }

  private async getCollection() {
    const data = await this.api.fetch<Collection>(
      `/orgs/${this.orgId}/collections/${this.collectionId}/replay.json`,
    );

    return collectionSchema.parse(data);
  }

  private async getArchivedItems<T extends "crawl" | "upload">(
    params?: Partial<{
      crawlType: T;
      state: CrawlState[];
    }> &
      APIPaginationQuery &
      APISortQuery,
    signal?: AbortSignal,
  ) {
    const query = queryString.stringify(
      { ...params },
      {
        arrayFormat: "comma",
      },
    );
    const data = await this.api.fetch<
      APIPaginatedList<
        T extends "crawl" ? Crawl : T extends "upload" ? Upload : Crawl | Upload
      >
    >(
      `/orgs/${this.orgId}/all-crawls?collectionId=${this.collectionId}&${query}`,
      { signal },
    );

    return data;
  }

  private async removeArchivedItem(id: string) {
    try {
      await this.api.fetch(
        `/orgs/${this.orgId}/collections/${this.collectionId}/remove`,
        {
          method: "POST",
          body: JSON.stringify({ crawlIds: [id] }),
        },
      );

      this.notify.toast({
        message: msg(str`Successfully removed item from Collection.`),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });
      void this.fetchCollection();

      const archivedItems = this.archivedItemsPoll.value;
      let nextPage = this.archivedItemsPagination.page;

      if (archivedItems) {
        const { page, items } = archivedItems;

        // Update page if last item
        nextPage = items.length === 1 && page > 1 ? page - 1 : page;
      }

      if (nextPage !== this.archivedItemsPagination.page) {
        this.archivedItemsPagination = {
          ...this.archivedItemsPagination,
          page: nextPage,
        };
      } else {
        void this.archivedItemsPoll.run();
      }
    } catch (e) {
      console.debug((e as Error | undefined)?.message);
      this.notify.toast({
        message: msg(
          "Sorry, couldn’t remove item from Collection at this time.",
        ),
        variant: "danger",
        icon: "exclamation-octagon",
      });
    }
  }

  private async saveDescription() {
    if (!this.descriptionEditor?.checkValidity()) {
      // TODO
      return;
    }

    const description = this.descriptionEditor.value;

    try {
      await this.api.fetch<Collection>(
        `/orgs/${this.orgId}/collections/${this.collectionId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            description,
          }),
        },
      );

      this.notify.toast({
        message: msg("Description updated."),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });

      if (this.collection) {
        this.collection = {
          ...this.collection,
          description,
        };
      }
      this.isEditingDescription = false;

      void this.fetchCollection();
    } catch (err) {
      console.debug(err);

      this.notify.toast({
        message: msg(
          "Sorry, couldn’t save collection description at this time.",
        ),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
    }
  }

  private async createIndex() {
    track(AnalyticsTrackEvent.EnableDedupe, {
      enable_dedupe_method: EnableDedupeMethod.CreateIndex,
    });

    try {
      await this.api.fetch(
        `/orgs/${this.orgId}/collections/${this.collectionId}/dedupeIndex/create`,
        {
          method: "POST",
        },
      );
      await this.fetchCollection();

      const count = this.collection?.crawlCount || 0;
      const items_count = this.localize.number(count);
      const plural_of_items = pluralOf("items", count);

      this.notify.toast({
        ...(count
          ? {
              title: msg("Created deduplication index."),
              message: msg(
                str`Importing ${items_count} archived ${plural_of_items}.`,
              ),
            }
          : {
              message: msg("Created deduplication index."),
            }),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });
    } catch (err) {
      console.debug(err);

      this.notify.toast({
        message: msg("Sorry, couldn’t create index at this time."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
    }
  }

  private async purgeIndex() {
    try {
      await this.api.fetch(
        `/orgs/${this.orgId}/collections/${this.collectionId}/dedupeIndex/purge`,
        {
          method: "POST",
        },
      );
      await this.fetchCollection();

      this.notify.toast({
        message: msg("Purging deduplication index..."),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });
    } catch (err) {
      const message =
        getIndexErrorMessage(err) ||
        msg("Sorry, couldn’t purge index at this time.");

      this.notify.toast({
        message,
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
    }
  }

  private async deleteIndex(params: { removeFromWorkflows: boolean }) {
    try {
      await this.api.fetch(
        `/orgs/${this.orgId}/collections/${this.collectionId}/dedupeIndex/delete`,
        {
          method: "POST",
          body: JSON.stringify(params),
        },
      );
      await this.fetchCollection();

      this.notify.toast({
        message: msg("Deleted deduplication index."),
        variant: "success",
        icon: "check2-circle",
        id: "update",
      });
    } catch (err) {
      const message =
        getIndexErrorMessage(err) ||
        msg("Sorry, couldn’t delete index at this time.");

      this.notify.toast({
        message,
        variant: "danger",
        icon: "exclamation-octagon",
        id: "update",
      });
    }
  }

  private async getPages(
    params: { url?: string; ts?: string } & APISortQuery & APIPaginationQuery,
    signal: AbortSignal,
  ) {
    const query = queryString.stringify({ ...params });

    return this.api.fetch<APIPaginatedList<PageSnapshot>>(
      `/orgs/${this.orgId}/collections/${this.collectionId}/pages?${query}`,
      { signal },
    );
  }

  private async uploadThumbnail(
    {
      url,
      timestamp,
      pageId,
    }: { url: string; timestamp: string; pageId: string },
    signal: AbortSignal,
  ) {
    const blob = await getThumbnailBlob(
      {
        collectionId: this.collectionId,
        rwp: this.replayEmbed,
        url,
        timestamp,
      },
      signal,
    );

    if (!blob) {
      throw new Error("thumbnail not found");
    }

    const fileName = `page-thumbnail_${pageId}.jpeg`;
    const file = new File([blob], fileName, {
      type: blob.type,
    });

    const searchParams = new URLSearchParams({
      filename: fileName,
      sourceUrl: url,
      sourceTs: timestamp,
      sourcePageId: pageId,
    });

    return this.api.upload(
      `/orgs/${this.orgId}/collections/${this.collectionId}/thumbnail?${searchParams.toString()}`,
      file,
      signal,
    );
  }

  private async updateThumbnail(
    {
      defaultThumbnailName,
    }: {
      defaultThumbnailName: string | null;
    },
    signal: AbortSignal,
  ) {
    return this.api.fetch<{ updated: boolean }>(
      `/orgs/${this.orgId}/collections/${this.collectionId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ defaultThumbnailName }),
        signal,
      },
    );
  }

  private async updateHomepage(
    params: { pageId?: string | null; url?: string; ts?: string },
    signal: AbortSignal,
  ) {
    return this.api.fetch(
      `/orgs/${this.orgId}/collections/${this.collectionId}/home-url`,
      {
        method: "POST",
        body: JSON.stringify(params),
        signal,
      },
    );
  }
}
