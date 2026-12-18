import { consume } from "@lit/context";
import { localized, msg, str } from "@lit/localize";
import { Task, TaskStatus } from "@lit/task";
import type { SlDropdown } from "@shoelace-style/shoelace";
import { addMinutes } from "date-fns/fp";
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { choose } from "lit/directives/choose.js";
import { guard } from "lit/directives/guard.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { until } from "lit/directives/until.js";
import { when } from "lit/directives/when.js";
import omitBy from "lodash/fp/omitBy";
import isNil from "lodash/isNil";
import queryString from "query-string";
import { type ReplayWebPage, type RwpUrlChangeEvent } from "replaywebpage";

import type { ArchivedItemSectionName } from "./archived-item-detail/archived-item-detail";

import { BtrixElement } from "@/classes/BtrixElement";
import type { Alert } from "@/components/ui/alert";
import { parsePage, type PageChangeEvent } from "@/components/ui/pagination";
import activeCrawlsCountContext, {
  type ActiveCrawlsCountContext,
} from "@/context/active-crawls-count";
import { makeUpdateActiveCrawlsCountEvent } from "@/context/active-crawls-count/events";
import { ClipboardController } from "@/controllers/clipboard";
import { SearchParamsValue } from "@/controllers/searchParamsValue";
import { CrawlStatus } from "@/features/archived-items/crawl-status";
import type {
  ReplayPage,
  ReplayPageListSelectEvent,
} from "@/features/archived-items/replay-page-list";
import { missingDependenciesNotice } from "@/features/archived-items/templates/missing-dependencies-notice";
import { ReplayView } from "@/features/archived-items/templates/page-list-view-control";
import { ShareableNotice } from "@/features/crawl-workflows/templates/shareable-notice";
import {
  Action,
  type BtrixSelectActionEvent,
} from "@/features/crawl-workflows/workflow-action-menu/types";
import type { BtrixChangeCrawlStateFilterEvent } from "@/features/crawls/crawl-state-filter";
import { dialogLabel } from "@/layouts/dialogHeader";
import { pageError } from "@/layouts/pageError";
import { pageNav, type Breadcrumb } from "@/layouts/pageHeader";
import { OrgTab, WorkflowTab } from "@/routes";
import { deleteConfirmation, noData, notApplicable } from "@/strings/ui";
import {
  APIErrorDetail,
  type APIPaginatedList,
  type APIPaginationQuery,
} from "@/types/api";
import type {
  ArchivedItemPage,
  Crawl,
  CrawlLog,
  Seed,
  Workflow,
} from "@/types/crawler";
import { type CrawlState } from "@/types/crawlState";
import {
  workflowParamsSchema,
  type StorageSeedFile,
  type WorkflowParams,
} from "@/types/workflow";
import { isApiError } from "@/utils/api";
import { settingsForDuplicate } from "@/utils/crawl-workflows/settingsForDuplicate";
import {
  DEFAULT_MAX_SCALE,
  isActive,
  isPaused,
  isRateLimited,
  isSkipped,
  isSuccessfullyFinished,
  renderName,
} from "@/utils/crawler";
import { humanizeSchedule } from "@/utils/cron";
import { humanizeExecutionSeconds } from "@/utils/executionTimeFormatter";
import {
  completeOnboardingStep,
  OnboardingStep,
} from "@/utils/onboarding/onboardingEvents";
import { isArchivingDisabled } from "@/utils/orgs";
import { pluralOf } from "@/utils/pluralize";
import { formatRwpTimestamp } from "@/utils/replay";
import { objectSearchParams } from "@/utils/searchParams/object";
import { tw } from "@/utils/tailwind";
import {
  isActivelyCrawling,
  isRunningNotPaused,
  isRunningNotStopping,
  rangeBrowserWindows,
} from "@/utils/workflow";

import "@/features/archived-items/replay-page-list";

export const EDIT_DIALOG_PARAM_NAME = "editDialog";
export enum EditDialogValues {
  Exclusions = "exclusions",
}

const POLL_INTERVAL_SECONDS = 10;
const CRAWLS_PAGINATION_NAME = "crawlsPage";

const isLoading = (task: Task) => task.status === TaskStatus.PENDING;

// Omit null or undefined values from object
const omitNil = omitBy(isNil);

/**
 * Usage:
 * ```ts
 * <btrix-workflow-detail></btrix-workflow-detail>
 * ```
 */
@customElement("btrix-workflow-detail")
@localized()
export class WorkflowDetail extends BtrixElement {
  @consume({ context: activeCrawlsCountContext, subscribe: true })
  activeCrawlsCount?: ActiveCrawlsCountContext;

  @property({ type: String })
  workflowId!: string;

  @property({ type: String })
  workflowTab?: WorkflowTab;

  @property({ type: Boolean })
  isEditing = false;

  @property({ type: Boolean })
  isCrawler!: boolean;

  @property({ type: String })
  openDialogName?: "scale" | "cancel" | "stop" | "delete" | "deleteCrawl";

  private readonly editDialog = new SearchParamsValue<null | EditDialogValues>(
    this,
    (value, params) => {
      if (value) {
        params.set(EDIT_DIALOG_PARAM_NAME, value);
      } else {
        params.delete(EDIT_DIALOG_PARAM_NAME);
      }
      return params;
    },
    (params) => params.get(EDIT_DIALOG_PARAM_NAME) as EditDialogValues | null,
  );

  @property({ type: Number })
  maxBrowserWindows = DEFAULT_MAX_SCALE;

  @property({ type: String, useDefault: true })
  lastCrawlId?: Workflow["lastCrawlId"];

  @state()
  private isDialogVisible = false;

  @state()
  private isCancelingRun = false;

  @state()
  private crawlToDelete: Crawl | null = null;

  @state()
  private replayStartPage?: ReplayPage;

  @state()
  private crawlsParams: { state?: CrawlState[] } & APIPaginationQuery = {
    page: parsePage(
      new URLSearchParams(location.search).get(CRAWLS_PAGINATION_NAME),
    ),
  };

  private readonly replayPage = new SearchParamsValue<ReplayPage>(
    this,
    ...objectSearchParams<ReplayPage>({ keys: ["url", "ts"] }),
  );

  @query("#pausedNotice")
  private readonly pausedNotice?: Alert | null;

  @query("replay-web-page")
  private readonly replayEmbed?: ReplayWebPage | null;

  // Keep previous values to use when editing
  private readonly prevValues: {
    workflow?: Awaited<ReturnType<WorkflowDetail["getWorkflow"]>>;
    seeds?: APIPaginatedList<Seed>;
  } = {};

  private readonly workflowTask = new Task(this, {
    task: async ([workflowId, isEditing], { signal }) => {
      if (!workflowId) throw new Error("required `workflowId` missing");

      this.stopPoll();

      if (isEditing && this.prevValues.workflow) {
        return this.prevValues.workflow;
      }

      const workflow = await this.getWorkflow(workflowId, signal);

      this.prevValues.workflow = workflow;

      if (this.isCancelingRun) {
        this.isCancelingRun = !isActive(workflow);
      }

      if (
        // Last crawl ID can also be set in `runNow()`
        workflow.lastCrawlId !== this.lastCrawlId
      ) {
        this.lastCrawlId = workflow.lastCrawlId;
      }

      return workflow;
    },
    args: () => [this.workflowId, this.isEditing] as const,
  });

  private readonly seedsTask = new Task(this, {
    task: async ([workflowId, isEditing], { signal }) => {
      if (!workflowId) throw new Error("required `workflowId` missing");

      if (isEditing && this.prevValues.seeds) {
        return this.prevValues.seeds;
      }

      return await this.getSeeds(workflowId, signal);
    },
    args: () => [this.workflowId, this.isEditing] as const,
  });

  private readonly seedFileTask = new Task(this, {
    task: async ([workflow], { signal }) => {
      if (!workflow) return;
      if (!workflow.config.seedFileId) return null;

      return await this.getSeedFile(workflow.config.seedFileId, signal);
    },
    args: () => [this.workflowTask.value, this.isEditing] as const,
  });

  private readonly latestCrawlTask = new Task(this, {
    task: async ([lastCrawlId], { signal }) => {
      if (!lastCrawlId) return null;

      const crawl = await this.getCrawl(lastCrawlId, signal);

      if (!this.replayStartPage && crawl.firstSeed) {
        this.replayStartPage = { url: crawl.firstSeed };
      }

      return crawl;
    },
    args: () => [this.lastCrawlId] as const,
  });

  private readonly logTotalsTask = new Task(this, {
    task: async ([lastCrawlId], { signal }) => {
      if (!lastCrawlId) return null;

      return await this.getLogTotals(lastCrawlId, signal);
    },
    args: () => [this.lastCrawlId] as const,
  });

  private readonly crawlsTask = new Task(this, {
    task: async ([workflowId, crawlsParams], { signal }) => {
      if (!workflowId) throw new Error("required `workflowId` missing");

      return await this.getCrawls(workflowId, crawlsParams, signal);
    },
    args: () => [this.workflowId, this.crawlsParams, this.lastCrawlId] as const,
  });

  private readonly pollTask = new Task(this, {
    task: async ([workflow, isEditing]) => {
      if (!workflow || isEditing) {
        return;
      }

      if (workflow.lastCrawlId) {
        await Promise.all([
          this.latestCrawlTask.taskComplete,
          this.logTotalsTask.taskComplete,
          this.crawlsTask.taskComplete,
        ]);
      }

      return window.setTimeout(async () => {
        void this.workflowTask.run();
        const currWorkflow = await this.workflowTask.taskComplete;

        const crawlChanged =
          workflow.lastCrawlState !== currWorkflow.lastCrawlState ||
          // Handle edge case where workflow may have finished and started
          // within the same poll interval:
          workflow.lastCrawlId !== currWorkflow.lastCrawlId;
        const wasActive = isActive(workflow);

        // Retrieve additional data based on current tab
        if (this.isRunning) {
          switch (this.groupedWorkflowTab) {
            case WorkflowTab.LatestCrawl: {
              void this.latestCrawlTask.run();
              void this.logTotalsTask.run();
              break;
            }
            case WorkflowTab.Crawls: {
              void this.crawlsTask.run();
              break;
            }
            default:
              break;
          }
        } else if (crawlChanged) {
          // Refresh all data
          void this.latestCrawlTask.run();
          void this.logTotalsTask.run();
          void this.crawlsTask.run();

          // Reset dialog if previously running
          if (
            wasActive &&
            (this.openDialogName === "scale" ||
              this.editDialog.value == EditDialogValues.Exclusions)
          ) {
            this.closeDialogs();
          }
        }
      }, POLL_INTERVAL_SECONDS * 1000);
    },
    args: () => [this.workflowTask.value, this.isEditing] as const,
  });

  private readonly runNowTask = new Task(this, {
    task: async (_args, { signal }) => {
      this.stopPoll();

      await this.runNow(signal);

      // Make best guess until next tick
      this.dispatchEvent(
        makeUpdateActiveCrawlsCountEvent({
          userOrg: (this.activeCrawlsCount?.userOrg ?? 0) + 1,
        }),
      );

      await this.workflowTask.run();

      return this.workflow;
    },
  });

  private readonly scaleTask = new Task(this, {
    task: async ([value], { signal }) => {
      this.stopPoll();

      await this.scale(value as Crawl["scale"], signal);

      await this.workflowTask.run();

      return this.workflow;
    },
  });

  private readonly pauseResumeTask = new Task(this, {
    task: async (_args, { signal }) => {
      this.stopPoll();

      await this.pauseResume(signal);

      void this.crawlsTask.run();
      await this.workflowTask.run();

      return this.workflow;
    },
  });

  private readonly stopTask = new Task(this, {
    task: async (_args, { signal }) => {
      this.stopPoll();

      await this.stop(signal);

      void this.crawlsTask.run();
      await this.workflowTask.run();

      return this.workflow;
    },
  });

  private readonly cancelTask = new Task(this, {
    task: async (_args, { signal }) => {
      this.stopPoll();

      await this.cancel(signal);

      // Make best guess until next tick
      this.dispatchEvent(
        makeUpdateActiveCrawlsCountEvent({
          userOrg: Math.max(0, (this.activeCrawlsCount?.userOrg ?? 0) - 1),
        }),
      );

      void this.crawlsTask.run();
      await this.workflowTask.run();

      return this.workflow;
    },
  });

  // TODO Use task render function
  private get workflow() {
    return this.workflowTask.value;
  }
  private get seeds() {
    return this.seedsTask.value;
  }
  private get crawls() {
    return this.crawlsTask.value;
  }

  private get isReady() {
    if (!this.workflow) return false;

    if (this.workflow.lastCrawlId) {
      if (this.groupedWorkflowTab === WorkflowTab.LatestCrawl) {
        return Boolean(this.latestCrawlTask.value);
      }

      if (this.groupedWorkflowTab === WorkflowTab.Crawls) {
        return Boolean(this.crawlsTask.value);
      }
    }

    if (this.groupedWorkflowTab === WorkflowTab.Settings) {
      return Boolean(this.seedsTask.value);
    }

    return true;
  }

  // Workflow is active and not paused
  private get isRunning() {
    if (!this.workflow) return;
    return isRunningNotPaused(this.workflow);
  }

  private get isSkippedOrCanceled() {
    if (!this.workflow?.lastCrawlState) return null;

    return (
      this.workflow.lastCrawlState === "canceled" ||
      isSkipped({ state: this.workflow.lastCrawlState })
    );
  }

  // Crawl is explicitly running
  private get isCrawling() {
    if (!this.workflow) return;
    return isActivelyCrawling(this.workflow);
  }

  private get isPaused() {
    return isPaused(this.workflow?.lastCrawlState || "");
  }

  private get isResuming() {
    return this.workflow?.lastCrawlShouldPause === false && this.isPaused;
  }

  // Differentiate between archived item and crawl ID, since
  // non-successful crawls do not show up in the archived item list.
  private get archivedItemId() {
    if (!this.workflow) return;

    return (
      this.workflow.lastCrawlState &&
      isSuccessfullyFinished({ state: this.workflow.lastCrawlState }) &&
      this.workflow.lastCrawlId
    );
  }

  private readonly tabLabels: Record<WorkflowTab, string> = {
    [WorkflowTab.LatestCrawl]: msg("Latest Crawl"),
    crawls: msg("Crawls"),
    logs: msg("Logs"),
    settings: msg("Settings"),
  };

  private get groupedWorkflowTab() {
    return this.workflowTab === WorkflowTab.Logs
      ? WorkflowTab.LatestCrawl
      : this.workflowTab;
  }

  private get basePath() {
    return `${this.navigate.orgBasePath}/workflows/${this.workflowId}`;
  }

  private get reviewUrl() {
    return `${this.basePath}/crawls/${
      this.lastCrawlId
    }/review/screenshots?from=workflow`;
  }

  connectedCallback(): void {
    this.redirectHash();
    super.connectedCallback();
  }

  disconnectedCallback(): void {
    this.stopPoll();
    super.disconnectedCallback();
  }

  protected willUpdate(changedProperties: PropertyValues): void {
    if (
      (changedProperties.has("workflowTab") ||
        changedProperties.has("isEditing")) &&
      !this.isEditing &&
      !this.workflowTab
    ) {
      this.workflowTab = WorkflowTab.LatestCrawl;
    }
    if (changedProperties.has("openDialogName") && this.openDialogName) {
      this.closeEditDialog();
    }
    if (changedProperties.has("lastCrawlId")) {
      this.replayPage.setValue({});
    }

    if (changedProperties.has("replayPage.internalValue")) {
      if (!this.replayStartPage && this.replayPage.value.url) {
        this.replayStartPage = this.replayPage.value;
      }
    }
  }

  firstUpdated() {
    if (!this.replayStartPage && this.replayPage.value.url) {
      this.replayStartPage = this.replayPage.value;
    }

    if (this.openDialogName === "scale") {
      void this.showDialog();
    } else if (this.editDialog.value === EditDialogValues.Exclusions) {
      this.openEditDialog();
    }
  }

  render() {
    if (this.workflowTask.status === TaskStatus.ERROR) {
      return this.workflowTask.render({
        error: this.renderPageError,
      });
    }

    if (this.isEditing && this.isCrawler) {
      return html`
        <div class="grid grid-cols-1 gap-7 pb-7">${this.renderEditor()}</div>
      `;
    }

    return html`
      <div class="grid grid-cols-1 gap-7 pb-7">
        <div class="col-span-1">${this.renderBreadcrumbs()}</div>

        <div>
          <header class="col-span-1 mb-3 flex flex-wrap gap-2">
            <div
              class="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1.5"
            >
              <btrix-detail-page-title
                .item=${this.workflow}
              ></btrix-detail-page-title>
              ${when(this.workflow?.shareable, ShareableNotice)}
              ${when(
                this.workflow?.inactive,
                () => html`
                  <btrix-badge class="min-h-5" variant="warning"
                    >${msg("Inactive")}</btrix-badge
                  >
                `,
              )}
              ${when(this.workflow?.tags, (tags) =>
                tags.length
                  ? html`<div class="flex grow basis-full flex-wrap gap-1.5">
                      ${tags.map(
                        (tag) =>
                          html`<btrix-tag size="small">${tag}</btrix-tag>`,
                      )}
                    </div>`
                  : nothing,
              )}
            </div>

            <div class="flex-0 ml-auto flex flex-wrap justify-end gap-2">
              ${when(
                this.isCrawler && this.workflow && !this.workflow.inactive,
                this.renderActions,
              )}
            </div>
          </header>

          <section
            class="col-span-1 rounded-lg border px-4 py-2"
            aria-busy="${this.workflowTask.status === TaskStatus.INITIAL ||
            this.workflowTask.status === TaskStatus.PENDING}"
          >
            ${this.renderDetails()}
          </section>
        </div>

        ${when(
          this.isReady && this.groupedWorkflowTab,
          this.renderTabList,
          this.renderLoading,
        )}
      </div>

      <btrix-dialog
        .label=${msg("Stop Crawl?")}
        .open=${this.openDialogName === "stop"}
        @sl-request-close=${() => (this.openDialogName = undefined)}
        @sl-show=${this.showDialog}
        @sl-after-hide=${() => (this.isDialogVisible = false)}
      >
        ${msg(
          "Pages currently being crawled will be completed and saved, and finished pages will be kept, but all remaining pages in the queue will be discarded. Are you sure you want to stop crawling?",
        )}
        <div slot="footer" class="flex justify-between">
          <sl-button
            size="small"
            .autofocus=${true}
            @click=${() => (this.openDialogName = undefined)}
            >${msg("Keep Crawling")}</sl-button
          >
          <sl-button
            size="small"
            variant="primary"
            ?loading=${isLoading(this.stopTask)}
            @click=${async () => {
              await this.stopTask.run();
              this.openDialogName = undefined;
            }}
            >${msg("Stop Crawling")}</sl-button
          >
        </div>
      </btrix-dialog>
      <btrix-dialog
        .label=${msg("Cancel Crawl?")}
        .open=${this.openDialogName === "cancel"}
        @sl-request-close=${() => (this.openDialogName = undefined)}
        @sl-show=${this.showDialog}
        @sl-after-hide=${() => (this.isDialogVisible = false)}
      >
        ${msg(
          "Canceling will discard all pages crawled. Are you sure you want to discard them?",
        )}
        <div slot="footer" class="flex justify-between">
          <sl-button
            size="small"
            .autofocus=${true}
            @click=${() => (this.openDialogName = undefined)}
            >${msg("Keep Crawling")}</sl-button
          >
          <sl-button
            size="small"
            variant="danger"
            ?loading=${isLoading(this.cancelTask)}
            @click=${async () => {
              await this.cancelTask.run();
              this.openDialogName = undefined;
            }}
            >${msg(html`Cancel & Discard Crawl`)}</sl-button
          >
        </div>
      </btrix-dialog>
      <btrix-delete-item-dialog
        .item=${this.crawlToDelete || undefined}
        ?open=${this.openDialogName === "deleteCrawl"}
        @sl-hide=${() => (this.openDialogName = undefined)}
        @sl-after-hide=${() => (this.isDialogVisible = false)}
        @btrix-confirm=${() => {
          this.openDialogName = undefined;
          if (this.crawlToDelete) {
            void this.deleteCrawl(this.crawlToDelete);
          }
        }}
      >
        ${this.crawlToDelete?.finished
          ? html`<span slot="name"
              >${msg("crawl that finished on")}
              <strong class="font-semibold"
                >${this.localize.date(this.crawlToDelete.finished)}</strong
              ></span
            >`
          : nothing}
      </btrix-delete-item-dialog>
      <btrix-dialog
        .label=${msg("Edit Browser Windows")}
        .open=${this.openDialogName === "scale"}
        @sl-request-close=${() => (this.openDialogName = undefined)}
        @sl-show=${this.showDialog}
        @sl-after-hide=${() => (this.isDialogVisible = false)}
      >
        ${this.isDialogVisible ? this.renderEditScale() : ""}
      </btrix-dialog>
      <btrix-dialog
        .label=${msg("Delete Workflow?")}
        .open=${this.openDialogName === "delete"}
        @sl-request-close=${() => (this.openDialogName = undefined)}
        @sl-show=${this.showDialog}
        @sl-after-hide=${() => (this.isDialogVisible = false)}
      >
        ${deleteConfirmation(renderName(this.workflow))}
        <div slot="footer" class="flex justify-between">
          <sl-button
            size="small"
            .autofocus=${true}
            @click=${() => (this.openDialogName = undefined)}
            >${msg("Cancel")}</sl-button
          >
          <sl-button
            size="small"
            variant="danger"
            @click=${async () => {
              void this.delete();
              this.openDialogName = undefined;
            }}
            >${msg("Delete Workflow")}</sl-button
          >
        </div>
      </btrix-dialog>
    `;
  }

  private readonly renderPageError = (err: unknown) => {
    if (isApiError(err) && err.statusCode >= 400 && err.statusCode < 500) {
      // API returns a 422 for non existing CIDs
      return html`<btrix-not-found></btrix-not-found>`;
    }

    console.error(err);

    const email = this.appState.settings?.supportEmail;

    return pageError({
      heading: msg("Sorry, something unexpected went wrong"),
      detail: msg("Try reloading the page."),
      primaryAction: html`<sl-button
        @click=${() => window.location.reload()}
        size="small"
        >${msg("Reload")}</sl-button
      >`,
      secondaryAction: email
        ? html`
            ${msg("If the problem persists, please reach out to us.")}
            <br />
            <btrix-link href="mailto:${email}">
              ${msg("Contact Support")}
            </btrix-link>
          `
        : undefined,
    });
  };

  private renderBreadcrumbs() {
    const breadcrumbs: Breadcrumb[] = [
      {
        href: `${this.navigate.orgBasePath}/workflows`,
        content: msg("Workflows"),
      },
    ];

    if (this.isEditing) {
      breadcrumbs.push(
        {
          href: this.basePath,
          content: this.workflow ? renderName(this.workflow) : undefined,
        },
        {
          content: msg("Edit Settings"),
        },
      );
    } else {
      breadcrumbs.push({
        content: this.workflow ? renderName(this.workflow) : undefined,
      });
    }

    return pageNav(breadcrumbs);
  }

  private readonly renderTabList = (tab: WorkflowTab) => html`
    <btrix-tab-group active=${tab} placement="start">
      <header
        class="mb-2 flex h-7 items-end justify-between text-lg font-medium"
      >
        <div class="flex items-center gap-2">
          <h3>${this.tabLabels[tab]}</h3>
          ${tab === WorkflowTab.LatestCrawl
            ? this.renderDedupeBadge()
            : nothing}
        </div>
        <div class="flex items-center gap-2">${this.renderPanelAction()}</div>
      </header>

      ${this.renderTab(WorkflowTab.LatestCrawl)}
      ${this.renderTab(WorkflowTab.Crawls)}
      ${this.renderTab(WorkflowTab.Settings)}

      <btrix-tab-group-panel name=${WorkflowTab.Crawls}>
        ${this.renderCrawls()}
      </btrix-tab-group-panel>
      <btrix-tab-group-panel name=${WorkflowTab.LatestCrawl}>
        ${this.renderRateLimitedNotice()} ${this.renderPausedNotice()}
        ${this.renderLatestCrawl()}
      </btrix-tab-group-panel>
      <btrix-tab-group-panel name=${WorkflowTab.Settings}>
        ${this.renderSettings()}
      </btrix-tab-group-panel>
    </btrix-tab-group>
  `;

  private renderPanelAction() {
    const latestCrawl = this.latestCrawlTask.value;

    if (this.groupedWorkflowTab === WorkflowTab.LatestCrawl && latestCrawl) {
      const latestCrawlId = latestCrawl.id;
      const authToken = this.authState?.headers.Authorization.split(" ")[1];
      const disableDownload = this.isRunning;
      const disableReplay = !latestCrawl.fileSize;
      const replayHref = `/api/orgs/${this.orgId}/all-crawls/${latestCrawlId}/download?auth_bearer=${authToken}&preferSingleWACZ=true`;
      const replayFilename = `browsertrix-${latestCrawlId}.wacz`;

      return html`
        <btrix-copy-button
          class="mt-0.5"
          value=${latestCrawlId}
          content=${msg("Copy Item ID")}
          hoist
        ></btrix-copy-button>
        <btrix-popover
          content=${msg(
            "Downloads are disabled while running. Pause the crawl or wait for the crawl to finish to download.",
          )}
          placement="top"
          ?disabled=${!disableDownload}
        >
          <sl-button-group>
            <btrix-popover
              content=${this.localize.bytes(latestCrawl.fileSize || 0)}
              placement="top"
              ?disabled=${disableReplay}
            >
              <sl-button
                size="small"
                href=${replayHref}
                download=${replayFilename}
                ?disabled=${disableDownload || disableReplay}
              >
                <sl-icon name="cloud-download" slot="prefix"></sl-icon>
                ${msg("Download")}
              </sl-button>
            </btrix-popover>
            <sl-dropdown distance="4" placement="bottom-end" hoist>
              <sl-button
                slot="trigger"
                size="small"
                caret
                ?disabled=${disableDownload}
              >
                <sl-visually-hidden
                  >${msg("Download options")}</sl-visually-hidden
                >
              </sl-button>
              <sl-menu>
                <btrix-menu-item-link
                  href=${replayHref}
                  ?disabled=${disableDownload || disableReplay}
                  download=${replayFilename}
                >
                  <sl-icon name="cloud-download" slot="prefix"></sl-icon>
                  ${msg("Item")}
                  ${latestCrawl.fileSize
                    ? html` <btrix-badge slot="suffix"
                        >${this.localize.bytes(
                          latestCrawl.fileSize,
                        )}</btrix-badge
                      >`
                    : nothing}
                </btrix-menu-item-link>
                <btrix-menu-item-link
                  href=${`/api/orgs/${this.orgId}/crawls/${this.lastCrawlId}/logs?auth_bearer=${authToken}`}
                  download
                >
                  <sl-icon name="download" slot="prefix"></sl-icon>
                  ${msg("Logs")}
                </btrix-menu-item-link>
              </sl-menu>
            </sl-dropdown>
          </sl-button-group>
        </btrix-popover>
      `;
    }

    if (this.workflowTab === WorkflowTab.Settings) {
      return html`
        ${this.appState.isCrawler
          ? html`<btrix-copy-button
              name="filetype-json"
              value=${ifDefined(
                this.workflow &&
                  this.seeds &&
                  JSON.stringify(this.settingsToJson(), null, 2),
              )}
              content=${msg("Copy as JSON")}
              size="medium"
            >
            </btrix-copy-button>`
          : nothing}
        ${this.isCrawler
          ? html`<sl-tooltip content=${msg("Edit Workflow Settings")}>
              <sl-icon-button
                name="gear"
                class="text-base"
                href="${this.basePath}?edit"
                @click=${this.navigate.link}
              >
              </sl-icon-button>
            </sl-tooltip>`
          : nothing}
      `;
    }

    return nothing;
  }

  private renderTab(tabName: WorkflowTab) {
    const isActive = tabName === this.workflowTab;
    return html`
      <btrix-tab-group-tab
        slot="nav"
        panel=${tabName}
        href="${this.basePath}/${tabName}"
        aria-selected=${isActive}
        @click=${this.navigate.link}
      >
        ${choose(tabName, [
          [
            WorkflowTab.LatestCrawl,
            () => html`<sl-icon name="gear-wide-connected"></sl-icon>`,
          ],
          [WorkflowTab.Crawls, () => html`<sl-icon name="list-ul"></sl-icon>`],
          [
            WorkflowTab.Settings,
            () => html`<sl-icon name="file-code-fill"></sl-icon>`,
          ],
        ])}
        ${this.tabLabels[tabName]}
        ${choose(tabName, [
          [
            WorkflowTab.LatestCrawl,
            () =>
              this.workflow?.isCrawlRunning
                ? html`<btrix-badge variant="success">
                    ${msg("Active")}
                  </btrix-badge>`
                : nothing,
          ],
          [
            WorkflowTab.Crawls,
            () =>
              this.workflow
                ? html`<btrix-badge>
                    ${this.localize.number(
                      this.workflow.crawlCount +
                        (this.workflow.isCrawlRunning ? 1 : 0),
                    )}
                  </btrix-badge>`
                : nothing,
          ],
        ])}
      </btrix-tab-group-tab>
    `;
  }

  private readonly renderEditor = () => html`
    <div class="col-span-1">${this.renderBreadcrumbs()}</div>

    <header
      class="scrim scrim-to-b relative z-10 col-span-1 mb-3 flex flex-wrap gap-2 before:-top-3 lg:sticky lg:top-3"
    >
      <btrix-detail-page-title .item=${this.workflow}></btrix-detail-page-title>
    </header>

    ${this.workflow && this.seeds && this.seedFileTask.value !== undefined
      ? html`
          <btrix-workflow-editor
            .initialWorkflow=${this.workflow}
            .initialSeeds=${this.seeds.items}
            .initialSeedFile=${this.seedFileTask.value || undefined}
            configId=${this.workflowId}
            @reset=${() => this.navigate.to(this.basePath)}
          ></btrix-workflow-editor>
        `
      : until(
          Promise.all([
            this.workflowTask.taskComplete,
            this.seedsTask.taskComplete,
            this.seedFileTask.taskComplete,
          ])
            .catch(this.renderPageError)
            .then(this.renderLoading),
          this.renderLoading(),
        )}
  `;

  private get disablePauseResume() {
    if (!this.workflow) return true;

    // disable pause/resume button if desired state is already in the process of being set.
    // if crawl is running, and pause requested (shouldPause is true), don't allow clicking Pausing
    // if crawl not running, and resume requested (shouldPause is false), don't allow clicking Resume

    return (
      this.workflow.lastCrawlShouldPause ===
        !isPaused(this.workflow.lastCrawlState || "") ||
      isLoading(this.pauseResumeTask)
    );
  }

  private readonly renderActions = () => {
    if (!this.workflow) return;

    const archivingDisabled = isArchivingDisabled(this.org, true);
    const cancelStopLoading = this.isCancelingRun;
    const paused = this.isPaused;

    const hidePauseResume =
      !this.lastCrawlId ||
      this.isCancelingRun ||
      this.workflow.lastCrawlState === "starting" ||
      this.workflow.lastCrawlStopping;
    const disablePauseResume =
      this.disablePauseResume ||
      cancelStopLoading ||
      (paused && archivingDisabled);
    const pauseResumeLoading = isLoading(this.pauseResumeTask);

    return html`
      ${this.renderPausedNotice({ truncate: true })}
      ${when(
        this.workflow.isCrawlRunning,
        () => html`
          <sl-button-group>
            ${when(
              !hidePauseResume,
              () => html`
                <sl-button
                  size="small"
                  @click=${() => void this.pauseResumeTask.run()}
                  ?disabled=${disablePauseResume}
                  variant=${ifDefined(paused ? "primary" : undefined)}
                >
                  ${pauseResumeLoading
                    ? html`<sl-spinner slot="prefix"></sl-spinner>`
                    : html`
                        <sl-icon
                          name=${paused ? "play-circle" : "pause-circle"}
                          slot="prefix"
                        ></sl-icon>
                      `}
                  <span>${paused ? msg("Resume") : msg("Pause")}</span>
                </sl-button>
              `,
            )}
            <sl-button
              size="small"
              @click=${() => (this.openDialogName = "stop")}
              ?disabled=${!this.lastCrawlId ||
              this.isCancelingRun ||
              this.workflow?.lastCrawlStopping}
            >
              <sl-icon name="dash-square" slot="prefix"></sl-icon>
              <span>${msg("Stop")}</span>
            </sl-button>
            <sl-button
              size="small"
              @click=${() => (this.openDialogName = "cancel")}
              ?disabled=${!this.lastCrawlId || this.isCancelingRun}
            >
              <sl-icon
                name="x-octagon"
                slot="prefix"
                class="text-danger"
              ></sl-icon>
              <span class="text-danger">${msg("Cancel")}</span>
            </sl-button>
          </sl-button-group>
        `,
        this.renderRunNowButton,
      )}

      <sl-dropdown
        placement="bottom-end"
        distance="4"
        hoist
        @btrix-select=${this.onSelectAction}
      >
        <sl-button slot="trigger" size="small" caret
          >${msg("Actions")}</sl-button
        >
        <btrix-workflow-action-menu
          .workflow=${this.workflow}
          .latestCrawl=${this.latestCrawlTask.value}
          .logTotals=${this.logTotalsTask.value}
          ?hidePauseResume=${hidePauseResume}
          ?disablePauseResume=${disablePauseResume}
          ?cancelingRun=${this.isCancelingRun}
        ></btrix-workflow-action-menu>
      </sl-dropdown>
    `;
  };

  private readonly onSelectAction = (e: BtrixSelectActionEvent) => {
    const dropdown = e.currentTarget as SlDropdown;

    switch (e.detail.item.action) {
      case Action.Run:
        void this.runNowTask.run();
        break;
      case Action.TogglePauseResume:
        void this.pauseResumeTask.run();
        break;
      case Action.Stop:
        this.openDialogName = "stop";
        break;
      case Action.Cancel:
        this.openDialogName = "cancel";
        break;
      case Action.EditBrowserWindows:
        this.openDialogName = "scale";
        break;
      case Action.EditExclusions:
        this.openEditDialog();
        break;
      case Action.Duplicate:
        void this.duplicateConfig();
        break;
      case Action.Delete:
        this.openDialogName = "delete";
        break;
      default:
        console.debug("unknown workflow action:", e.detail.item.action);
        break;
    }

    void dropdown.hide();
    dropdown.focusOnTrigger();
  };

  private renderDetails() {
    if (!this.workflow) {
      return html`<div class="h-14">
        <span class="sr-only">${msg("Loading details")}</span>
      </div>`;
    }

    return html`
      <btrix-desc-list horizontal>
        ${this.renderDetailItem(
          msg("Status"),
          (workflow) => html`
            <btrix-crawl-status
              state=${workflow.lastCrawlState || msg("No Crawls Yet")}
              ?stopping=${workflow.lastCrawlStopping}
              ?shouldPause=${workflow.lastCrawlShouldPause}
            ></btrix-crawl-status>
          `,
        )}
        ${this.renderDetailItem(msg("Last Run"), (workflow) =>
          workflow.lastRun
            ? // TODO Use `lastStartedByName` when it's updated to be null for scheduled runs
              this.localize.relativeDate(workflow.lastRun, {
                prefix:
                  workflow.lastRun === workflow.lastCrawlStartTime
                    ? msg("Started")
                    : msg("Finished"),
              })
            : html`<span class="text-neutral-400">${msg("Never")}</span>`,
        )}
        ${this.renderDetailItem(msg("Schedule"), (workflow) =>
          workflow.schedule
            ? html`
                <div>
                  ${humanizeSchedule(workflow.schedule, {
                    length: "short",
                  })}
                </div>
              `
            : html`<span class="text-neutral-400">${msg("None")}</span>`,
        )}
        ${this.renderDetailItem(msg("Total Size"), (workflow) =>
          workflow.lastRun
            ? html` ${this.localize.bytes(Number(workflow.totalSize), {
                unitDisplay: "narrow",
              })}`
            : notApplicable,
        )}
        ${this.renderDetailItem(
          msg("Last Modified"),
          (workflow) =>
            html`${this.localize.relativeDate(workflow.modified)} ${msg("by")}
            ${workflow.modifiedByName}`,
        )}
      </btrix-desc-list>
    `;
  }

  private renderDetailItem(
    label: string | TemplateResult,
    renderContent: (workflow: Workflow) => TemplateResult | string | number,
  ) {
    return html`
      <btrix-desc-list-item
        label=${label}
        ?live=${this.workflow?.isCrawlRunning}
      >
        ${when(
          this.workflow,
          renderContent,
          () => html`<sl-skeleton class="w-full"></sl-skeleton>`,
        )}
      </btrix-desc-list-item>
    `;
  }

  private renderCrawls() {
    const showReplay = !this.isRunning;

    return html`
      <section>
        <div
          class="mb-3 flex items-center justify-between rounded-lg border bg-neutral-50 p-3 text-neutral-500"
        >
          <div class="flex-wap flex items-center gap-2">
            <span class="whitespace-nowrap text-sm text-neutral-500">
              ${msg("Filter by:")}
            </span>
            <btrix-crawl-state-filter
              .states=${this.crawlsParams.state}
              @btrix-change=${(e: BtrixChangeCrawlStateFilterEvent) => {
                this.crawlsParams = {
                  ...this.crawlsParams,
                  page: 1,
                  state: e.detail.value,
                };
              }}
            ></btrix-crawl-state-filter>
            ${when(
              this.crawlsParams.state?.length,
              () => html`
                <sl-button
                  class="[--sl-color-primary-600:var(--sl-color-neutral-500)] part-[label]:font-medium"
                  size="small"
                  variant="text"
                  @click=${() => {
                    this.crawlsParams = {
                      ...this.crawlsParams,
                      state: undefined,
                    };
                  }}
                >
                  <sl-icon slot="prefix" name="x-lg"></sl-icon>
                  ${msg("Clear")}
                </sl-button>
              `,
            )}
          </div>
        </div>

        <div class="mx-2">
          <btrix-crawl-list workflowId=${this.workflowId}>
            ${when(
              this.crawls,
              (crawls) =>
                crawls.items.map(
                  (crawl: Crawl) =>
                    html` <btrix-crawl-list-item
                      href="${this.basePath}/${isActive(crawl) && !showReplay
                        ? WorkflowTab.LatestCrawl
                        : `${WorkflowTab.Crawls}/${crawl.id}`}"
                      .crawl=${crawl}
                    >
                      <sl-menu slot="menu">
                        <sl-menu-item
                          @click=${() =>
                            ClipboardController.copyToClipboard(crawl.id)}
                        >
                          <sl-icon name="copy" slot="prefix"></sl-icon>
                          ${msg("Copy Crawl ID")}
                        </sl-menu-item>
                        ${when(
                          this.isCrawler && !isActive(crawl),
                          () => html`
                            <sl-divider></sl-divider>
                            <sl-menu-item
                              class="menu-item-danger"
                              @click=${() => this.confirmDeleteCrawl(crawl)}
                            >
                              <sl-icon name="trash3" slot="prefix"></sl-icon>
                              ${msg("Delete Crawl")}
                            </sl-menu-item>
                          `,
                        )}
                      </sl-menu>
                    </btrix-crawl-list-item>`,
                ),
              () =>
                this.crawlsTask.render({
                  pending: () => html`
                    <div class="col-span-full mt-2 py-3 text-center">
                      <sl-spinner class="text-xl"></sl-spinner>
                    </div>
                  `,
                  error: () => html`
                    <div class="col-span-full p-3 text-center">
                      <btrix-alert variant="danger"
                        >${msg(
                          "Sorry, couldn't retrieve crawls at this time",
                        )}</btrix-alert
                      >
                    </div>
                  `,
                }),
            )}
          </btrix-crawl-list>
        </div>
        ${when(this.crawls, (crawls) =>
          crawls.total
            ? html`
                <footer class="my-4 flex justify-center">
                  <btrix-pagination
                    name=${CRAWLS_PAGINATION_NAME}
                    page=${crawls.page}
                    totalCount=${crawls.total}
                    size=${crawls.pageSize}
                    @page-change=${(e: PageChangeEvent) => {
                      this.crawlsParams = {
                        ...this.crawlsParams,
                        page: e.detail.page,
                      };
                    }}
                  >
                  </btrix-pagination>
                </footer>
              `
            : html`
                <div class="p-4">
                  <p class="text-center text-neutral-400">
                    ${this.crawlsParams.state
                      ? msg("No matching crawls found.")
                      : msg("No crawls yet.")}
                  </p>
                </div>
              `,
        )}
      </section>
    `;
  }

  private readonly renderStatusMenuItem = (state: CrawlState) => {
    const { icon, label } = CrawlStatus.getContent({ state });

    return html`<sl-option value=${state}>${icon}${label}</sl-option>`;
  };

  private readonly renderLatestCrawl = () => {
    if (!this.lastCrawlId || this.isSkippedOrCanceled) {
      return this.renderInactiveCrawlMessage();
    }

    const logTotals = this.logTotalsTask.value;
    const watchable = this.isRunning;
    const showReplay = !watchable;

    return html`
      <div class="mb-3 rounded-lg border px-4 py-2">
        ${this.renderCrawlDetails()}
      </div>

      <btrix-tab-group active=${this.workflowTab || WorkflowTab.LatestCrawl}>
        <btrix-tab-group-tab
          slot="nav"
          panel=${WorkflowTab.LatestCrawl}
          href="${this.basePath}/${WorkflowTab.LatestCrawl}"
          @click=${(e: MouseEvent) => this.navigate.link(e, undefined, false)}
        >
          ${showReplay
            ? html`
                <sl-icon name="collection-play"></sl-icon>
                ${msg("Replay")}
              `
            : html`
                <sl-icon name="collection-play-fill"></sl-icon>
                ${msg("Watch")}
              `}
        </btrix-tab-group-tab>
        <btrix-tab-group-tab
          slot="nav"
          panel=${WorkflowTab.Logs}
          href="${this.basePath}/${WorkflowTab.Logs}"
          @click=${(e: MouseEvent) => this.navigate.link(e, undefined, false)}
        >
          <sl-icon name="terminal-fill"></sl-icon>
          ${this.tabLabels.logs}
          ${logTotals?.errors
            ? html`<btrix-badge variant="danger">
                ${this.localize.number(logTotals.errors)}
                ${pluralOf("errors", logTotals.errors)}
              </btrix-badge>`
            : nothing}
        </btrix-tab-group-tab>
        ${when(
          this.archivedItemId,
          (id) => html`
            <sl-dropdown slot="nav" distance="4" hoist>
              <sl-button slot="trigger" size="small" caret variant="text">
                <sl-icon slot="prefix" name="info-square-fill"></sl-icon>
                ${msg("More Info")}
              </sl-button>
              <sl-menu>
                <btrix-menu-item-link
                  href="${this.basePath}/crawls/${id}#overview"
                >
                  <sl-icon name="info-circle-fill" slot="prefix"></sl-icon>
                  ${msg("View Metadata")}
                </btrix-menu-item-link>
                <btrix-menu-item-link href="${this.basePath}/crawls/${id}#qa">
                  <sl-icon name="clipboard2-data-fill" slot="prefix"></sl-icon>
                  ${msg("View Quality Assurance")}
                </btrix-menu-item-link>

                <btrix-menu-item-link
                  href="${this.basePath}/crawls/${id}#files"
                >
                  <sl-icon name="file-earmark-zip-fill" slot="prefix"></sl-icon>
                  ${msg("View WACZ Files")}
                </btrix-menu-item-link>
              </sl-menu>
            </sl-dropdown>
          `,
        )}

        <div slot="action" class="flex items-center gap-1">
          ${this.renderLatestCrawlAction()}
        </div>

        <btrix-tab-group-panel
          name=${WorkflowTab.LatestCrawl}
          class="mt-3 block"
        >
          <!-- Don't render tab panel content when tab isn't active to prevent too many API calls -->
          ${when(this.workflowTab === WorkflowTab.LatestCrawl, () =>
            when(
              showReplay,
              this.renderInactiveWatchCrawl,
              this.renderWatchCrawl,
            ),
          )}
        </btrix-tab-group-panel>
        <btrix-tab-group-panel name=${WorkflowTab.Logs} class="mt-3 block">
          ${when(this.workflowTab === WorkflowTab.Logs, this.renderLogs)}
        </btrix-tab-group-panel>
      </btrix-tab-group>
    `;
  };

  private readonly renderDedupeBadge = () => {
    const latestCrawl = this.latestCrawlTask.value;

    if (!latestCrawl) return;

    return html`<btrix-dedupe-badge
      .dependencies=${latestCrawl.requiresCrawls}
      .dependents=${latestCrawl.requiredByCrawls}
    ></btrix-dedupe-badge>`;
  };

  private readonly renderPausedNotice = (
    { truncate } = { truncate: false },
  ) => {
    if (
      !this.workflow ||
      !this.isPaused ||
      this.isResuming ||
      !this.workflow.lastCrawlPausedExpiry
    )
      return;

    const diff =
      new Date(this.workflow.lastCrawlPausedExpiry).valueOf() -
      new Date().valueOf();

    if (diff < 0) return;

    const formattedDate = this.localize.date(
      this.workflow.lastCrawlPausedExpiry,
    );

    const infoIcon = html`<sl-icon
      class="text-base"
      name="info-circle"
    ></sl-icon>`;

    if (truncate) {
      return html`
        <sl-tooltip>
          <btrix-badge
            class="cursor-default part-[base]:gap-1.5"
            variant="blue"
          >
            ${infoIcon}
            <div>
              ${this.localize.humanizeDuration(diff, {
                unitCount: diff / 1000 / 60 < 10 ? 2 : 1,
              })}
              ${msg("left to resume")}
            </div>
          </btrix-badge>

          <div slot="content">
            ${msg(str`This crawl will stop on ${formattedDate}.`)}
            ${msg(
              "Pages crawled so far will be saved, but the crawl will not be resumable.",
            )}
          </div>
        </sl-tooltip>
      `;
    }

    return html`
      <btrix-alert
        id="pausedNotice"
        class="sticky top-2 z-50 part-[base]:mb-5"
        variant="info"
      >
        <div class="mb-2 flex justify-between">
          <span class="inline-flex items-center gap-1.5">
            ${infoIcon}
            <strong class="font-medium">
              ${msg("This crawl is currently paused.")}
            </strong>
          </span>
          <sl-button
            class="part-[base]:min-h-5 part-[base]:leading-5"
            size="small"
            variant="text"
            @click=${() => this.pausedNotice?.hide()}
          >
            <sl-icon slot="prefix" name="check-lg"></sl-icon>
            ${msg("Dismiss")}
          </sl-button>
        </div>
        <div class="text-pretty text-neutral-600">
          <p class="mb-2">
            ${msg(
              str`If the crawl isn't resumed by ${formattedDate}, the crawl will stop gracefully.`,
            )}
            ${msg("All pages crawled so far will be saved.")}
          </p>
          <p class="mb-2">
            ${msg(
              "You can replay or download your crawl while it's paused to assess whether to resume the crawl.",
            )}
          </p>
        </div>
      </btrix-alert>
    `;
  };

  private renderRateLimitedNotice() {
    const latestCrawl = this.latestCrawlTask.value;

    if (!latestCrawl || !isRateLimited(latestCrawl)) {
      return;
    }

    const expiryDate = this.appState.settings?.rateLimitDurationMinutes
      ? addMinutes(this.appState.settings.rateLimitDurationMinutes)(
          latestCrawl.rateLimitedAt,
        )
      : null;

    return html`
      <btrix-alert class="sticky top-2 z-50 part-[base]:mb-5" variant="warning">
        <div class="mb-2 flex justify-between">
          <span class="inline-flex items-center gap-1.5">
            <sl-icon
              class="text-base"
              name="exclamation-diamond-fill"
            ></sl-icon>
            <strong class="font-medium">
              ${msg("Rate Limiting Detected")}
            </strong>
          </span>
        </div>
        <div class="text-pretty">
          <p>
            ${msg(
              "This crawl is running slower due to being rate limited by a website being crawled.",
            )}
            ${when(expiryDate, (date) => {
              const date_to_pause = html`<strong class="font-medium"
                >${this.localize.date(date)}</strong
              >`;
              return msg(
                html`The crawl will automatically pause after ${date_to_pause}
                if rate limiting continues.`,
                {
                  desc: "`date_to_pause` example: '01/01/2036, 01:00 PM'",
                },
              );
            })}
            <a
              target="_blank"
              href="${this.env.docsUrl ??
              ""}user-guide/running-crawl/#rate-limit-detection"
            >
              <strong class="font-semibold"
                >${msg("More Information")}</strong
              ></a
            >
          </p>
        </div>
      </btrix-alert>
    `;
  }

  private renderLatestCrawlAction() {
    if (!this.workflow || !this.lastCrawlId) return;

    const watchable = this.isRunning;

    if (watchable) {
      if (!this.isCrawler) return;

      const canEditBrowserWindows =
        isRunningNotStopping(this.workflow) && !this.isCancelingRun;
      const windowCount = this.workflow.browserWindows || 1;

      return html`
        <div class="text-xs text-neutral-500">
          ${msg("Running in")} ${this.localize.number(windowCount)}
          ${pluralOf("browserWindows", windowCount)}
        </div>

        <btrix-popover
          content=${msg(
            "Browser windows can only be edited while a crawl is starting or running",
          )}
          ?disabled=${canEditBrowserWindows}
        >
          <sl-icon-button
            name="plus-slash-minus"
            label=${msg("Increase or decrease")}
            ?disabled=${!canEditBrowserWindows}
            @click=${() => (this.openDialogName = "scale")}
          >
          </sl-icon-button>
        </btrix-popover>
      `;
    }
  }

  private readonly renderCrawlDetails = () => {
    const latestCrawl = this.latestCrawlTask.value;
    const rateLimited = latestCrawl && isRateLimited(latestCrawl);
    const skeleton = html`<sl-skeleton class="w-full"></sl-skeleton>`;

    const duration = (workflow: Workflow) => {
      if (!workflow.lastCrawlStartTime) return skeleton;

      return this.localize.humanizeDuration(
        (workflow.lastCrawlTime && !workflow.isCrawlRunning
          ? new Date(workflow.lastCrawlTime)
          : new Date()
        ).valueOf() - new Date(workflow.lastCrawlStartTime).valueOf(),
      );
    };

    const rateLimitedTime = () => {
      if (!rateLimited) return skeleton;

      return html`<span class="text-warning">
        ${this.localize.humanizeDuration(
          new Date().valueOf() - new Date(latestCrawl.rateLimitedAt).valueOf(),
        )}
      </span>`;
    };

    const execTime = () => {
      if (!latestCrawl) return skeleton;

      return humanizeExecutionSeconds(latestCrawl.crawlExecSeconds, {
        style: "short",
      });
    };

    const crawledPages = (workflow: Workflow) => {
      if (!latestCrawl) return skeleton;

      if (workflow.isCrawlRunning) {
        return this.localize.number(+(latestCrawl.stats?.done || 0));
      }

      return this.localize.number(latestCrawl.pageCount || 0);
    };

    const foundPages = () => {
      if (!latestCrawl) return skeleton;

      const found = +(latestCrawl.stats?.found || 0);

      return this.localize.number(found);
    };

    const qa = (workflow: Workflow) => {
      if (!latestCrawl) return html`<sl-skeleton class="w-24"></sl-skeleton>`;

      if (!isSuccessfullyFinished({ state: workflow.lastCrawlState })) {
        return notApplicable;
      }

      return html`<div class="inline-flex items-center gap-2">
        ${latestCrawl.reviewStatus || !this.isCrawler
          ? html`<btrix-qa-review-status
              status=${ifDefined(latestCrawl.reviewStatus)}
            ></btrix-qa-review-status>`
          : html`<sl-button
              class="micro -ml-2"
              size="small"
              variant="text"
              href=${this.reviewUrl}
              @click=${this.navigate.link}
            >
              <sl-icon slot="prefix" name="plus-lg"></sl-icon>
              ${msg("Review Pages")}
            </sl-button> `}
      </div> `;
    };

    return html`
      <btrix-desc-list horizontal>
        ${this.renderDetailItem(msg("Run Duration"), (workflow) =>
          isLoading(this.runNowTask)
            ? html`${until(
                this.runNowTask.taskComplete.then((workflow) =>
                  workflow ? duration(workflow) : noData,
                ),
                html`<sl-spinner class="text-base"></sl-spinner>`,
              )}`
            : duration(workflow),
        )}
        ${rateLimited
          ? this.renderDetailItem(msg("Rate Limited Time"), rateLimitedTime)
          : nothing}
        ${this.renderDetailItem(msg("Execution Time"), () =>
          isLoading(this.runNowTask)
            ? html`${until(
                this.runNowTask.taskComplete.then((workflow) =>
                  workflow ? execTime() : noData,
                ),
                html`<sl-spinner class="text-base"></sl-spinner>`,
              )}`
            : execTime(),
        )}
        ${this.renderDetailItem(msg("Pages Crawled"), crawledPages)}
        ${this.workflow && this.workflow.isCrawlRunning
          ? this.renderDetailItem(msg("Pages Found"), foundPages)
          : nothing}
        ${this.renderDetailItem(msg("Size"), (workflow) =>
          this.localize.bytes(workflow.lastCrawlSize || 0, {
            unitDisplay: "narrow",
          }),
        )}
        ${this.workflow && !this.workflow.isCrawlRunning
          ? this.renderDetailItem(msg("QA Rating"), qa)
          : nothing}
      </btrix-desc-list>
    `;
  };

  private readonly renderWatchCrawl = () => {
    if (!this.authState || !this.workflow?.lastCrawlState) return "";

    // Show custom message if crawl is active but not explicitly running
    let waitingMsg: string | null = null;

    if (!this.isCrawling) {
      switch (this.workflow.lastCrawlState) {
        case "starting":
          waitingMsg = msg("Crawl starting...");
          break;

        case "waiting_capacity":
          waitingMsg = msg(
            "Crawl waiting for available resources before it can continue...",
          );
          break;

        case "waiting_org_limit":
          waitingMsg = msg(
            "Crawl waiting for others to finish, concurrent limit per Organization reached...",
          );
          break;

        case "waiting_dedupe_index":
          waitingMsg = msg("Crawl waiting for deduplication index...");
          break;

        default:
          if (this.isCancelingRun) {
            waitingMsg = msg("Canceling crawl run...");
          } else {
            // TODO Handle finishing by checking if there are any URLs left in the queue
            console.debug("crawl may be finishing");
          }
          break;
      }
    }

    const watchable = this.isRunning && !this.isCancelingRun;
    const authToken = this.authState.headers.Authorization.split(" ")[1];

    return html`
      ${when(
        watchable && this.workflow,
        (workflow) => html`
          <div id="screencast-crawl">
            <btrix-screencast
              authToken=${authToken}
              .crawlId=${this.lastCrawlId ?? undefined}
              numBrowsersPerInstance=${this.appState.settings
                ?.numBrowsersPerInstance || 1}
              browserWindows=${workflow.browserWindows}
            ></btrix-screencast>
          </div>

          <section class="mt-8">${this.renderExclusions()}</section>
        `,
        () =>
          waitingMsg
            ? html`<div class="rounded-lg border p-3">
                <p class="text-sm text-neutral-600 motion-safe:animate-pulse">
                  ${waitingMsg}
                </p>
              </div>`
            : this.renderInactiveCrawlMessage(),
      )}
    `;
  };

  private readonly renderInactiveWatchCrawl = () => {
    if (!this.workflow) return;

    if (!this.lastCrawlId || !this.workflow.lastCrawlSize) {
      return this.renderInactiveCrawlMessage();
    }

    return html`
      ${when(this.latestCrawlTask.value, (crawl) =>
        crawl.missingRequiresCrawls?.length
          ? missingDependenciesNotice({
              ids: crawl.missingRequiresCrawls,
              dependenciesHref: `${this.navigate.orgBasePath}/${OrgTab.Workflows}/${crawl.cid}/${WorkflowTab.Crawls}/${crawl.id}#${"dependencies" satisfies ArchivedItemSectionName}`,
              topCss: tw`top-12`,
            })
          : nothing,
      )}
      ${when(this.latestCrawlTask.value, this.renderReplay)}
    `;
  };

  private renderInactiveCrawlMessage() {
    if (!this.workflow) return;

    let message = msg("This workflow hasn’t been run yet.");

    if (this.lastCrawlId) {
      switch (this.workflow.lastCrawlState) {
        case "canceled":
          message = msg("This crawl can’t be replayed since it was canceled.");
          break;
        case "failed":
        case "failed_not_logged_in":
          message = msg("This crawl can’t be replayed because it failed.");
          break;
        default:
          message = msg("Replay is not available for this crawl.");
          break;
      }
    }

    const actionButton = (workflow: Workflow) => {
      if (!workflow.lastCrawlId) return;

      const failedStates = ["failed", "failed_not_logged_in"];

      if (failedStates.includes(workflow.lastCrawlState || "")) {
        return html`<div class="mt-4">
          <sl-button
            size="small"
            href="${this.basePath}/logs"
            @click=${this.navigate.link}
          >
            ${msg("View Error Logs")}
            <sl-icon slot="prefix" name="terminal-fill"></sl-icon>
          </sl-button>
        </div>`;
      }

      return html`<div class="mt-4">
        <sl-button
          size="small"
          href="${this.basePath}/crawls/${workflow.lastCrawlId}"
          @click=${this.navigate.link}
        >
          ${msg("View Crawl Details")}
          <sl-icon slot="suffix" name="arrow-right"></sl-icon>
        </sl-button>
      </div>`;
    };

    return html`
      <section
        class="flex h-56 min-h-max flex-col items-center justify-center rounded-lg border p-4"
      >
        <p class="text-base font-medium">${message}</p>

        ${when(
          this.isCrawler && !this.lastCrawlId,
          () => html`<div class="mt-4">${this.renderRunNowButton()}</div>`,
        )}
        ${when(this.workflow, actionButton)}
      </section>
    `;
  }

  private readonly renderReplay = (latestCrawl: Crawl) => {
    const query = queryString.stringify({ withDependencies: true });
    const replaySource = `/api/orgs/${latestCrawl.oid}/crawls/${this.lastCrawlId}/replay.json?${query}`;
    const headers = this.authState?.headers;
    const config = JSON.stringify({ headers });

    const replayStartUrl = this.replayStartPage?.url || "";
    const replayStartTs = this.replayStartPage?.ts || "";

    return html`
      <div
        class="aspect-video overflow-hidden rounded-lg border mb-3 replay-panel scroll-mt-2"
      >
        ${guard(
          [replaySource, replayStartUrl, replayStartTs],
          () =>
            html`<replay-web-page
              source="${replaySource}"
              url=${replayStartUrl}
              ts=${replayStartTs}
              config="${config}"
              replayBase="/replay/"
              noSandbox="true"
              noCache="true"
              @rwp-url-change=${(e: RwpUrlChangeEvent) => {
                const url = e.detail.url;

                if (
                  !(
                    "replayNotFoundError" in e.detail &&
                    e.detail.replayNotFoundError
                  ) &&
                  url
                ) {
                  this.replayPage.setValue(e.detail);
                }

                completeOnboardingStep(OnboardingStep.ReplayItem);
              }}
            ></replay-web-page>`,
        )}
      </div>
      <btrix-archived-item-replay-page-list
        view=${ReplayView.Stacked}
        .itemId=${latestCrawl.id}
        .reviewUrl=${this.reviewUrl}
        @btrix-select=${(e: ReplayPageListSelectEvent) => {
          const page = e.detail.item;

          this.replayPage.setValue({
            url: page.url,
            ts: formatRwpTimestamp(page.ts),
          });
          this.navigateReplayEmbed(e.detail.item);
          this.shadowRoot
            ?.querySelector(".replay-panel")
            ?.scrollIntoView({ block: "start", behavior: "smooth" });
        }}
      ></btrix-archived-item-replay-page-list>
    `;
  };

  private readonly navigateReplayEmbed = (page: ArchivedItemPage) => {
    if (!this.replayEmbed) {
      console.debug("no this.replayEmbed");
      return;
    }

    this.replayEmbed.mainElement?.navigateReplayTo(
      page.url,
      // Although the timestamp isn't necessary since the same URL won't be crawled twice,
      // passing it during navigation prevents RWP from re-navigating to the latest timestamp
      page.ts ? { ts: formatRwpTimestamp(page.ts) || "" } : undefined,
    );
  };

  private readonly renderLogs = () => {
    return html`
      <div aria-live="polite" aria-busy=${isLoading(this.logTotalsTask)}>
        ${when(
          this.lastCrawlId,
          (crawlId) => html`
            <btrix-crawl-logs
              crawlId=${crawlId}
              liveKey=${ifDefined(
                (this.isCrawling && this.pollTask.value) || undefined,
              )}
              pageSize=${this.isCrawling ? 100 : 50}
            ></btrix-crawl-logs>
          `,
          () => this.renderNoCrawlLogs(),
        )}
      </div>
    `;
  };

  private readonly renderRunNowButton = () => {
    return html`
      <sl-tooltip
        content=${msg("Org Storage Full or Monthly Execution Minutes Reached")}
        ?disabled=${!this.org?.storageQuotaReached &&
        !this.org?.execMinutesQuotaReached}
      >
        <sl-button
          size="small"
          variant="primary"
          ?disabled=${this.org?.storageQuotaReached ||
          this.org?.execMinutesQuotaReached ||
          isLoading(this.runNowTask)}
          ?loading=${isLoading(this.runNowTask)}
          @click=${() => void this.runNowTask.run()}
        >
          <sl-icon slot="prefix" name="play"></sl-icon>
          ${msg("Run Crawl")}
        </sl-button>
      </sl-tooltip>
    `;
  };

  private renderNoCrawlLogs() {
    return html`
      <section
        class="flex h-56 min-h-max flex-col items-center justify-center rounded-lg border p-4"
      >
        <p class="text-base font-medium">
          ${msg("Logs will show here after you run a crawl.")}
        </p>
        ${when(
          this.isCrawler,
          () => html` <div class="mt-4">${this.renderRunNowButton()}</div> `,
        )}
      </section>
    `;
  }

  private renderExclusions() {
    const canEditExclusions =
      this.workflow &&
      isActivelyCrawling(this.workflow) &&
      !this.isCancelingRun;
    const openExclusionsDialog =
      this.editDialog.value === EditDialogValues.Exclusions;
    const exclusionRules = this.workflow?.config.exclude;

    return html`
      <header class="flex items-center justify-between">
        <h3 class="mb-2 text-base font-semibold leading-none">
          ${msg("Upcoming Pages")}
        </h3>
        <btrix-popover
          content=${msg("Enabled when crawl starts running.")}
          ?disabled=${canEditExclusions}
        >
          <sl-button
            size="small"
            @click=${() => this.openEditDialog()}
            ?disabled=${!canEditExclusions}
          >
            <sl-icon slot="prefix" name="file-earmark-diff"></sl-icon>
            ${msg("Edit Exclusion Rules")}
          </sl-button>
        </btrix-popover>
      </header>

      ${when(
        this.lastCrawlId,
        () => html`
          <btrix-crawl-queue
            .crawlId=${this.lastCrawlId ?? undefined}
            .exclusions=${exclusionRules || []}
            ?starting=${this.workflow?.lastCrawlState === "starting"}
            ?noPoll=${openExclusionsDialog}
          ></btrix-crawl-queue>
        `,
      )}

      <btrix-exclusion-editor-dialog
        crawlId=${ifDefined(this.lastCrawlId || undefined)}
        .exclusions=${exclusionRules}
        ?activeCrawl=${this.workflow?.lastCrawlState
          ? isActive({
              state: this.workflow.lastCrawlState,
              stopping: this.workflow.lastCrawlStopping,
            })
          : false}
        ?open=${openExclusionsDialog}
        @sl-hide=${(e: CustomEvent) => {
          e.stopPropagation();
          this.closeEditDialog();
        }}
        @btrix-saved=${this.handleExclusionChange}
      >
        ${dialogLabel({
          title: msg("Edit Exclusion Rules"),
          subtitle: renderName(this.workflow),
        })}
      </btrix-exclusion-editor-dialog>
    `;
  }

  private renderEditScale() {
    if (!this.workflow) return;

    const scaleOptions = [];

    if (this.appState.settings) {
      for (const value of rangeBrowserWindows(this.appState.settings)) {
        scaleOptions.push({
          value,
          label: value,
        });
      }
    }

    return html`
      <div>
        <p class="mb-4 text-neutral-600">
          ${msg(
            "Change the number of browser windows crawling in parallel. This change will take effect immediately on the currently running crawl and update crawl workflow settings.",
          )}
        </p>
        <sl-radio-group value=${this.workflow.browserWindows}>
          ${scaleOptions.map(
            ({ value, label }) => html`
              <sl-radio-button
                value=${value}
                size="small"
                @click=${async () => {
                  await this.scaleTask.run([value]);
                  this.openDialogName = undefined;
                }}
                ?disabled=${isLoading(this.scaleTask)}
                >${label}</sl-radio-button
              >
            `,
          )}
        </sl-radio-group>
      </div>
      <div slot="footer" class="flex justify-between">
        <sl-button
          size="small"
          type="reset"
          @click=${() => {
            this.scaleTask.abort();
            this.openDialogName = undefined;
          }}
          >${msg("Cancel")}</sl-button
        >
      </div>
    `;
  }

  private renderSettings() {
    return html`<section
      class="rounded-lg border px-5 py-3"
      aria-live="polite"
      aria-busy=${isLoading(this.seedsTask)}
    >
      <btrix-config-details
        .crawlConfig=${this.workflow}
        .seeds=${this.seeds?.items}
        .seedFile=${this.seedFileTask.value || undefined}
        anchorLinks
      ></btrix-config-details>
    </section>`;
  }

  private readonly renderLoading = () =>
    html`<div class="my-24 flex w-full items-center justify-center text-3xl">
      <sl-spinner></sl-spinner>
    </div>`;

  /**
   * @note Only supports exclusions dialog at this time
   */
  private openEditDialog() {
    this.openDialogName = undefined;
    this.editDialog.setValue(EditDialogValues.Exclusions);
  }

  private closeEditDialog() {
    this.editDialog.setValue(null);
  }

  private closeDialogs() {
    this.openDialogName = undefined;
    this.closeEditDialog();
  }

  private readonly showDialog = async () => {
    await this.workflowTask.taskComplete;
    this.isDialogVisible = true;
  };

  private handleExclusionChange() {
    void this.workflowTask.run();
  }

  private async scale(value: Crawl["browserWindows"], signal: AbortSignal) {
    if (!this.lastCrawlId) return;

    try {
      const data = await this.api.fetch<{
        scaled: boolean;
        browserWindows: number;
      }>(`/orgs/${this.orgId}/crawls/${this.lastCrawlId}/scale`, {
        method: "POST",
        body: JSON.stringify({ browserWindows: +value }),
        signal,
      });

      if (data.scaled) {
        this.notify.toast({
          message: msg("Updated number of browser windows."),
          variant: "success",
          icon: "check2-circle",
          id: "browser-windows-update-status",
        });
      } else {
        throw new Error("unhandled API response");
      }
    } catch {
      this.notify.toast({
        message: msg(
          "Sorry, couldn't change number of browser windows at this time.",
        ),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "browser-windows-update-status",
      });
    }
  }

  private async getWorkflow(workflowId: string, signal: AbortSignal) {
    const data = await this.api.fetch<Workflow>(
      `/orgs/${this.orgId}/crawlconfigs/${workflowId}`,
      { signal },
    );
    return data;
  }

  private async getSeeds(workflowId: string, signal: AbortSignal) {
    const data = await this.api.fetch<APIPaginatedList<Seed>>(
      `/orgs/${this.orgId}/crawlconfigs/${workflowId}/seeds`,
      { signal },
    );
    return data;
  }

  private async getSeedFile(seedFileId: string, signal: AbortSignal) {
    const data = await this.api.fetch<StorageSeedFile>(
      `/orgs/${this.orgId}/files/${seedFileId}`,
      { signal },
    );
    return data;
  }

  private async getCrawls(
    workflowId: string,
    params: WorkflowDetail["crawlsParams"],
    signal: AbortSignal,
  ) {
    const query = queryString.stringify(
      {
        cid: workflowId,
        sortBy: "started",
        page: params.page ?? this.crawls?.page,
        pageSize: this.crawls?.pageSize ?? 50,
        ...params,
      },
      {
        arrayFormat: "comma",
      },
    );

    const data = await this.api.fetch<APIPaginatedList<Crawl>>(
      `/orgs/${this.orgId}/crawls?${query}`,
      { signal },
    );

    return data;
  }

  private stopPoll() {
    if (this.pollTask.value) {
      window.clearTimeout(this.pollTask.value);
    }

    this.pollTask.abort();
  }

  private async getCrawl(crawlId: Crawl["id"], signal: AbortSignal) {
    const query = queryString.stringify({ withDependencies: true });
    const data = await this.api.fetch<Crawl>(
      `/orgs/${this.orgId}/crawls/${crawlId}/replay.json?${query}`,
      { signal },
    );

    return data;
  }

  private async getLogTotals(crawlId: Crawl["id"], signal: AbortSignal) {
    const query = queryString.stringify({ pageSize: 1 });

    const [errors, behaviors] = await Promise.all([
      this.api.fetch<APIPaginatedList<CrawlLog>>(
        `/orgs/${this.orgId}/crawls/${crawlId}/errors?${query}`,
        { signal },
      ),
      this.api.fetch<APIPaginatedList<CrawlLog>>(
        `/orgs/${this.orgId}/crawls/${crawlId}/behaviorLogs?${query}`,
        { signal },
      ),
    ]);

    return {
      errors: errors.total,
      behaviors: behaviors.total,
    };
  }

  /**
   * Copy workflow settings to clipboard in JSON format
   * compatible with POST/PATCH API
   */
  private settingsToJson() {
    if (!this.workflow || !this.seeds) return;

    const params: WorkflowParams = {
      jobType: this.workflow.jobType,
      name: this.workflow.name,
      schedule: this.workflow.schedule,
      browserWindows: this.workflow.browserWindows,
      profileid: this.workflow.profileid,
      tags: this.workflow.tags,
      crawlTimeout: this.workflow.crawlTimeout,
      maxCrawlSize: this.workflow.maxCrawlSize,
      crawlFilenameTemplate: this.workflow.crawlFilenameTemplate,
      description: this.workflow.description,
      autoAddCollections: this.workflow.autoAddCollections,
      crawlerChannel: this.workflow.crawlerChannel,
      proxyId: this.workflow.proxyId,
      config: {
        ...this.workflow.config,
        seeds: this.workflow.config.seedFileId ? null : this.seeds.items,
      },
    };

    if (this.featureFlags.has("dedupeEnabled")) {
      params.dedupeCollId = this.workflow.dedupeCollId;
    }

    const { error } = workflowParamsSchema.safeParse(params);

    if (error) {
      console.debug(error);
    }

    // Omit null and undefined values
    return omitNil({
      ...params,
      config: omitNil(params.config),
    });
  }

  /**
   * Create a new template using existing template data
   */
  private async duplicateConfig() {
    if (!this.workflow) await this.workflowTask.taskComplete;

    if (this.workflow?.config.seedFileId) {
      await this.seedFileTask.taskComplete;
    } else {
      await this.seedsTask.taskComplete;
    }

    await this.updateComplete;
    if (!this.workflow) return;

    const seeds = this.seeds;

    const settings = settingsForDuplicate({
      workflow: this.workflow,
      seeds,
      seedFile: this.seedFileTask.value ?? undefined,
    });

    this.navigate.to(`${this.navigate.orgBasePath}/workflows/new`, settings);

    if (seeds && seeds.total > seeds.items.length) {
      const urlCount = this.localize.number(seeds.items.length);

      // This is likely an edge case for old workflows with >1,000 seeds
      // or URL list workflows created via API.
      this.notify.toast({
        title: msg(str`Partially copied workflow settings`),
        message: msg(str`Only the first ${urlCount} URLs were copied.`),
        variant: "warning",
        id: "workflow-copied-status",
      });
    } else {
      this.notify.toast({
        message: msg("Copied settings to new workflow."),
        variant: "success",
        icon: "check2-circle",
        id: "workflow-copied-status",
      });
    }
  }

  private async delete(): Promise<void> {
    if (!this.workflow) return;

    try {
      await this.api.fetch(
        `/orgs/${this.orgId}/crawlconfigs/${this.workflow.id}`,
        {
          method: "DELETE",
        },
      );

      this.navigate.to(`${this.navigate.orgBasePath}/workflows`);

      const workflow_name = html`<strong class="inline-flex"
        >${renderName(this.workflow)}</strong
      >`;
      this.notify.toast({
        message: msg(html`Deleted ${workflow_name} Workflow.`),
        variant: "success",
        icon: "check2-circle",
        id: "workflow-delete-status",
      });
    } catch {
      this.notify.toast({
        message: msg("Sorry, couldn't delete Workflow at this time."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "workflow-delete-status",
      });
    }
  }

  private async pauseResume(signal: AbortSignal) {
    if (!this.lastCrawlId) return;

    const shouldPause = !this.isPaused;

    try {
      const data = await this.api.fetch<{ success: boolean }>(
        `/orgs/${this.orgId}/crawls/${this.lastCrawlId}/${shouldPause ? "pause" : "resume"}`,
        {
          method: "POST",
          signal,
        },
      );
      if (data.success) {
        this.notify.toast({
          message: shouldPause
            ? msg("Pausing crawl.")
            : msg("Resuming paused crawl."),
          variant: "success",
          icon: "check2-circle",
          id: "crawl-action-status",
        });
      } else {
        throw data;
      }
    } catch {
      this.notify.toast({
        message: shouldPause
          ? msg("Something went wrong, couldn't pause crawl.")
          : msg("Something went wrong, couldn't resume paused crawl."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "crawl-action-status",
      });
    }
  }

  private async cancel(signal: AbortSignal) {
    if (!this.lastCrawlId) return;

    this.isCancelingRun = true;

    try {
      const data = await this.api.fetch<{ success: boolean }>(
        `/orgs/${this.orgId}/crawls/${this.lastCrawlId}/cancel`,
        {
          method: "POST",
          signal,
        },
      );
      if (data.success) {
        this.notify.toast({
          message: msg("Canceling crawl."),
          variant: "success",
          icon: "check2-circle",
          id: "crawl-action-status",
        });
      } else {
        throw data;
      }
    } catch {
      this.notify.toast({
        message: msg("Something went wrong, couldn't cancel crawl."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "crawl-action-status",
      });
    }
  }

  private async stop(signal: AbortSignal) {
    if (!this.lastCrawlId) return;

    try {
      const data = await this.api.fetch<{ success: boolean }>(
        `/orgs/${this.orgId}/crawls/${this.lastCrawlId}/stop`,
        {
          method: "POST",
          signal,
        },
      );
      if (data.success) {
        this.notify.toast({
          message: msg("Stopping crawl."),
          variant: "success",
          icon: "check2-circle",
          id: "crawl-action-status",
        });
      } else {
        throw data;
      }
    } catch {
      this.notify.toast({
        message: msg("Something went wrong, couldn't stop crawl."),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "crawl-action-status",
      });
    }
  }

  private async runNow(signal: AbortSignal): Promise<void> {
    try {
      const data = await this.api.fetch<{ started: string | null }>(
        `/orgs/${this.orgId}/crawlconfigs/${this.workflowId}/run`,
        {
          method: "POST",
          signal,
        },
      );
      this.lastCrawlId = data.started;

      this.navigate.to(`${this.basePath}/${WorkflowTab.LatestCrawl}`);

      this.notify.toast({
        message: msg("Starting crawl."),
        variant: "success",
        icon: "check2-circle",
        id: "crawl-action-status",
      });
    } catch (e) {
      let message = msg("Sorry, couldn't run crawl at this time.");
      if (isApiError(e) && e.statusCode === 403) {
        if (e.details === "storage_quota_reached") {
          message = msg("Your org does not have enough storage to run crawls.");
        } else if (e.details === "exec_minutes_quota_reached") {
          message = msg(
            "Your org has used all of its execution minutes for this month.",
          );
        } else {
          message = msg("You do not have permission to run crawls.");
        }
      } else if (isApiError(e) && e.details == "proxy_not_found") {
        message = msg(
          "Your org doesn't have permission to use the proxy configured for this crawl.",
        );
      }
      this.notify.toast({
        message: message,
        variant: "danger",
        icon: "exclamation-octagon",
        id: "crawl-action-status",
      });
    }
  }

  private readonly confirmDeleteCrawl = (crawl: Crawl) => {
    this.crawlToDelete = crawl;
    this.openDialogName = "deleteCrawl";
  };

  private async deleteCrawl(crawl: Crawl) {
    try {
      const _data = await this.api.fetch(`/orgs/${crawl.oid}/crawls/delete`, {
        method: "POST",
        body: JSON.stringify({
          crawl_ids: [crawl.id],
        }),
      });
      this.crawlToDelete = null;
      void this.crawlsTask.run();

      this.notify.toast({
        message: msg(`Successfully deleted crawl`),
        variant: "success",
        icon: "check2-circle",
        id: "archived-item-delete-status",
      });

      // Update crawl count
      void this.workflowTask.run();
    } catch (e) {
      if (this.crawlToDelete) {
        this.confirmDeleteCrawl(this.crawlToDelete);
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
        id: "archived-item-delete-status",
      });
    }
  }

  /**
   * Handle redirects to new tabs introduced in
   * https://github.com/webrecorder/browsertrix/issues/2603
   */
  private redirectHash() {
    const hashValue = window.location.hash.slice(1);

    switch (hashValue) {
      case "watch":
        this.navigate.to(`${this.basePath}/${WorkflowTab.LatestCrawl}`, {
          replace: true,
        });
        break;
      case "crawls":
      case "logs":
      case "settings":
        this.navigate.to(`${this.basePath}/${hashValue}`, {
          replace: true,
        });
        break;
      default:
        break;
    }
  }
}
