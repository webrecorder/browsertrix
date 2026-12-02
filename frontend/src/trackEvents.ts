/**
 * All available analytics tracking events
 */

export enum AnalyticsTrackEvent {
  /**
   * Generic
   */
  PageView = "pageview",
  /**
   * General
   */
  ClickCreateNew = "Click create new",
  SaveForm = "Save form",
  ExitFormWithoutSaving = "Exit form without saving",
  /**
   * Collections
   */
  CopyShareCollectionLink = "Copy share collection link",
  DownloadPublicCollection = "Download public collection",
  MakeCollectionPublic = "Make collection public",
  /**
   * Workflows
   */
  ExpandWorkflowFormSection = "Expand workflow form section",
  /**
   * Browser profiles
   */
  StartBrowser = "Start browser",
  /**
   * QA
   */
  StartQAAnalysisRun = "Start QA analysis run",
  StopQAAnalysisRun = "Stop QA analysis run",
  CancelQAAnalysisRun = "Cancel QA analysis run",
  AddQARating = "Add QA rating",
  AddPageApproval = "Add page approval",
  AddPageComment = "Add page comment",
  /**
   * Behaviors
   */
  SelectCustomBehavior = "Select custom behavior",
  /**
   * Onboarding
   */
  CompleteOnboardingStep = "Completed onboarding step",
  FinishSetUp = "Finished set up",
  UndoFinishSetUp = "Undo finished set up",
  /**
   * User Guide
   */
  OpenedCrawlingOnePageGuide = "Opened crawling one page guide",
  OpenedCrawlingSocialMediaGuide = "Opened crawling social media guide",
  OpenedCrawlingWebsiteGuide = "Opened crawling website guide",
  ClickSearchGuides = "Clicked search guides",
  /**
   * Behaviors
   */
  SelectCustomBehavior = "Select custom behavior",
  /**
   * Deduplication
   */
  CreateDedupeIndex = "Create dedupe index",
  PurgeDedupeIndex = "Purge dedupe index",
  DeleteDedupeIndex = "Delete dedupe index",
  EnableWorkflowDedupe = "Enable workflow dedupe",
}
