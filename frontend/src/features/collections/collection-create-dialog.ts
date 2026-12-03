import { localized, msg, str } from "@lit/localize";
import type {
  SlInput,
  SlInputEvent,
  SlSelectEvent,
} from "@shoelace-style/shoelace";
import { serialize } from "@shoelace-style/shoelace/dist/utilities/form.js";
import { html } from "lit";
import {
  customElement,
  property,
  query,
  queryAsync,
  state,
} from "lit/decorators.js";
import { when } from "lit/directives/when.js";

import { DEFAULT_THUMBNAIL } from "./collection-thumbnail";

import { BtrixElement } from "@/classes/BtrixElement";
import type { Dialog } from "@/components/ui/dialog";
import type { SelectCollectionAccess } from "@/features/collections/select-collection-access";
import type { CollectionSavedEvent } from "@/pages/org/collection-detail/types";
import { alerts } from "@/strings/collections/alerts";
import { AnalyticsTrackEvent } from "@/trackEvents";
import {
  COLLECTION_CAPTION_MAX_LENGTH,
  COLLECTION_NAME_MAX_LENGTH,
  CollectionAccess,
  type Collection,
} from "@/types/collection";
import { FeatureName, track } from "@/utils/analytics";
import { isApiError } from "@/utils/api";
import { formValidator, maxLengthValidator } from "@/utils/form";
import slugifyStrict from "@/utils/slugify";

/**
 * @fires btrix-collection-saved CollectionSavedEvent Fires
 */
@customElement("btrix-collection-create-dialog")
@localized()
export class CollectionCreateDialog extends BtrixElement {
  @property({ type: Boolean })
  open = false;

  @state()
  isDialogVisible = false;

  @state()
  private isSubmitting = false;

  @state()
  private showPublicWarning = false;

  @query("btrix-select-collection-access")
  private readonly selectCollectionAccess?: SelectCollectionAccess | null;

  @queryAsync("#collectionForm")
  private readonly form!: Promise<HTMLFormElement>;

  private readonly checkFormValidity = formValidator(this);
  private readonly validateNameMax = maxLengthValidator(
    COLLECTION_NAME_MAX_LENGTH,
  );
  private readonly validateCaptionMax = maxLengthValidator(
    COLLECTION_CAPTION_MAX_LENGTH,
  );

  protected firstUpdated(): void {
    if (this.open) {
      this.isDialogVisible = true;
    }
  }

  render() {
    return html`<btrix-dialog
      label=${msg("Create a New Collection")}
      ?open=${this.open}
      @sl-show=${() => (this.isDialogVisible = true)}
      @sl-after-hide=${() => (this.isDialogVisible = false)}
      @sl-request-close=${() => {
        track(AnalyticsTrackEvent.ExitFormWithoutSaving, {
          feature_name: FeatureName.collection,
        });
      }}
      class="[--width:40rem]"
    >
      ${when(this.isDialogVisible, () => this.renderForm())}
      <div slot="footer" class="flex items-center justify-end gap-3">
        <sl-button
          class="mr-auto"
          size="small"
          @click=${async () => {
            // Using reset method instead of type="reset" fixes
            // incorrect getRootNode in Chrome
            (await this.form).reset();

            track(AnalyticsTrackEvent.ExitFormWithoutSaving, {
              feature_name: FeatureName.collection,
            });
          }}
          >${msg("Cancel")}</sl-button
        >

        <sl-button
          variant="primary"
          size="small"
          ?loading=${this.isSubmitting}
          ?disabled=${this.isSubmitting}
          @click=${async () => {
            // Using submit method instead of type="submit" fixes
            // incorrect getRootNode in Chrome
            const form = await this.form;
            const submitInput = form.querySelector<HTMLInputElement>(
              'input[type="submit"]',
            );
            form.requestSubmit(submitInput);

            track(AnalyticsTrackEvent.SaveForm, {
              feature_name: FeatureName.collection,
            });
          }}
          >${msg("Create Collection")}</sl-button
        >
      </div>
    </btrix-dialog>`;
  }

  private renderForm() {
    return html`
      <form id="collectionForm" @reset=${this.onReset} @submit=${this.onSubmit}>
        <sl-input
          class="with-max-help-text"
          name="name"
          label=${msg("Name")}
          placeholder=${msg("My Collection")}
          autocomplete="off"
          required
          help-text=${this.validateNameMax.helpText}
          @sl-input=${(e: SlInputEvent) => {
            const valid = this.validateNameMax.validate(e);

            if (!valid) return;

            const input = e.target as SlInput;
            const value = input.value;

            if (value && !slugifyStrict(value)) {
              input.setCustomValidity(
                msg("Please include at least one letter or number."),
              );
            }
          }}
        >
        </sl-input>
        <sl-textarea
          class="with-max-help-text"
          name="caption"
          placeholder=${msg("Summarize the collection's content")}
          autocomplete="off"
          rows="3"
          help-text=${this.validateCaptionMax.helpText}
          @sl-input=${this.validateCaptionMax.validate}
        >
          <span slot="label">
            ${msg("Summary")}
            <btrix-popover placement="top-start" hoist>
              <span slot="content">
                ${msg(
                  "Write a short description that summarizes this collection. If the collection is shareable, this will appear next to the collection name.",
                )}
                ${msg(
                  html`You can add a longer description in the “About” section
                  after creating the collection.`,
                )}
              </span>
              <sl-icon
                name="info-circle"
                style="vertical-align: -.175em"
              ></sl-icon>
            </btrix-popover>
          </span>
        </sl-textarea>

        <sl-divider></sl-divider>
        <btrix-select-collection-access
          @sl-select=${(e: SlSelectEvent) =>
            (this.showPublicWarning =
              (e.detail.item.value as CollectionAccess) ===
              CollectionAccess.Public)}
        ></btrix-select-collection-access>

        ${when(
          this.showPublicWarning && this.org,
          (org) => html`
            <btrix-alert variant="warning" class="mt-2">
              ${org.enablePublicProfile
                ? msg(
                    "This collection will be visible in the org public collection gallery, even without archived items. You may want to set visibility to 'Unlisted' until archived items have been added.",
                  )
                : html`
                    ${alerts.orgNotPublicWarning}
                    <a
                      class="ml-auto flex items-center gap-1.5 font-medium underline hover:no-underline"
                      href=${`${this.navigate.orgBasePath}/settings`}
                      target="_blank"
                    >
                      ${msg("Open org settings")}
                      <sl-icon name="box-arrow-up-right"></sl-icon>
                    </a>
                  `}
            </btrix-alert>
          `,
        )}

        <input class="offscreen" type="submit" />
      </form>
    `;
  }

  private async hideDialog() {
    void (await this.form).closest<Dialog>("btrix-dialog")!.hide();
  }

  private onReset() {
    void this.hideDialog();
  }

  private async onSubmit(event: SubmitEvent) {
    event.preventDefault();
    event.stopPropagation();

    const form = event.target as HTMLFormElement;
    const isValid = await this.checkFormValidity(form);

    if (!isValid) {
      return;
    }

    const { name, caption } = serialize(form) as {
      name: string;
      caption?: string;
    };

    this.isSubmitting = true;
    try {
      const accessValue =
        this.selectCollectionAccess?.value || CollectionAccess.Private;
      const slugValue = slugifyStrict(name);
      const body = JSON.stringify({
        name,
        caption,
        slug: slugifyStrict(name),
        access: accessValue,
        defaultThumbnailName: DEFAULT_THUMBNAIL,
      });
      const path = `/orgs/${this.orgId}/collections`;
      const method = "POST";
      const data = await this.api.fetch<Collection>(path, {
        method,
        body,
      });

      this.dispatchEvent(
        new CustomEvent<CollectionSavedEvent["detail"]>(
          "btrix-collection-saved",
          {
            detail: {
              id: data.id,
            },
          },
        ),
      );
      this.notify.toast({
        message: msg(str`Created "${data.name || name}" collection`),
        variant: "success",
        icon: "check2-circle",
        id: "collection-metadata-status",
      });
      void this.hideDialog();

      if (accessValue === CollectionAccess.Public) {
        track(AnalyticsTrackEvent.MakeCollectionPublic, {
          collection_slug: slugValue,
        });
      }
    } catch (e) {
      let message = isApiError(e) && e.message;
      if (message === "collection_name_taken") {
        message = msg("This name is already taken.");
      }
      this.notify.toast({
        message: message || msg("Something unexpected went wrong"),
        variant: "danger",
        icon: "exclamation-octagon",
        id: "collection-metadata-status",
      });
    }

    this.isSubmitting = false;
  }
}
