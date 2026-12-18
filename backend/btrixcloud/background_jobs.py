"""k8s background jobs"""

import os
import secrets
from collections.abc import AsyncGenerator, Callable
from datetime import datetime
from typing import TYPE_CHECKING, cast
from urllib.parse import urlsplit
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException
from kubernetes_asyncio.utils.create_from_yaml import FailToCreateError

from .crawlmanager import CrawlManager
from .models import (
    REASON_DELETING,
    AnyJob,
    BackgroundJob,
    BaseFile,
    BgJobType,
    CleanupSeedFilesJob,
    CopyReplicasJob,
    CreateReplicaJob,
    DeleteOrgFilesJob,
    DeleteOrgJob,
    DeleteReplicaJob,
    OptimizePagesJob,
    Organization,
    PaginatedBackgroundJobResponse,
    PostProcessUploadJob,
    ReAddOrgPagesJob,
    RecalculateOrgStatsJob,
    ReplicateFilesCronJob,
    RetryStuckUploadsJob,
    StorageRef,
    SuccessResponse,
    SuccessResponseId,
    UpdateCollStatsJob,
    User,
)
from .pagination import DEFAULT_PAGE_SIZE, paginated_format
from .storages import StorageOps
from .utils import dt_now, run_async_task

logger: structlog.stdlib.BoundLogger = structlog.get_logger(__name__)

if TYPE_CHECKING:
    from .basecrawls import BaseCrawlOps
    from .orgs import OrgOps
    from .profiles import ProfileOps
else:
    OrgOps = CrawlManager = BaseCrawlOps = ProfileOps = object


# ============================================================================
# pylint: disable=too-many-instance-attributes, too-many-public-methods
class BackgroundJobOps:
    """k8s background job management"""

    org_ops: OrgOps
    crawl_manager: CrawlManager
    storage_ops: StorageOps

    base_crawl_ops: BaseCrawlOps
    profile_ops: ProfileOps

    migration_jobs_scale: int

    # pylint: disable=too-many-locals, too-many-arguments, invalid-name, too-many-lines

    def __init__(self, mdb, email, user_manager, org_ops, crawl_manager, storage_ops):
        self.jobs = mdb["jobs"]

        self.email = email
        self.user_manager = user_manager

        self.org_ops = org_ops
        self.crawl_manager = crawl_manager
        self.storage_ops = storage_ops

        self.base_crawl_ops = cast(BaseCrawlOps, None)
        self.profile_ops = cast(ProfileOps, None)

        self.migration_jobs_scale = int(os.environ.get("MIGRATION_JOBS_SCALE", 1))

        self.router = APIRouter(
            prefix="/jobs",
            tags=["jobs"],
            responses={404: {"description": "Not found"}},
        )

    def set_ops(self, base_crawl_ops: BaseCrawlOps, profile_ops: ProfileOps) -> None:
        """basecrawlops and profileops for updating files"""
        self.base_crawl_ops = base_crawl_ops
        self.profile_ops = profile_ops

    def strip_bucket(self, endpoint_url: str) -> tuple[str, str]:
        """split the endpoint_url into the origin and return rest of endpoint as bucket path"""
        parts = urlsplit(endpoint_url)
        return os.path.join(f"{parts.scheme}://{parts.netloc}", ""), os.path.join(
            parts.path[1:], ""
        )

    async def handle_delete_replica_files_job_finished(
        self, job: DeleteReplicaJob | DeleteOrgFilesJob
    ) -> None:
        """After successful replica or org files deletion, delete cronjob if scheduled"""
        if job.schedule:
            await self.crawl_manager.delete_scheduled_deletion_job(job.id)

    async def create_delete_replica_jobs(
        self, org: Organization, file: BaseFile, object_id: str, object_type: str
    ) -> dict[str, bool | list[str]]:
        """Create a job to delete each replica for the given file"""
        ids = []

        for replica_ref in self.storage_ops.get_org_replicas_storage_refs(org):
            job_id = await self.create_delete_replica_job(
                org, file, object_id, object_type, replica_ref
            )
            if job_id:
                ids.append(job_id)

        return {"added": True, "ids": ids}

    async def create_delete_replica_job(
        self,
        org: Organization,
        file: BaseFile,
        object_id: str,
        object_type: str,
        replica_ref: StorageRef,
        force_start_immediately: bool = False,
        existing_job_id: str | None = None,
    ) -> str:
        """Create a job to delete one replica of a given file"""
        try:
            replica_storage = self.storage_ops.get_org_storage_by_ref(org, replica_ref)
            replica_endpoint, bucket_suffix = self.strip_bucket(
                replica_storage.endpoint_url
            )
            replica_file_path = bucket_suffix + file.filename

            delay_days = int(os.environ.get("REPLICA_DELETION_DELAY_DAYS", 0))
            if force_start_immediately:
                delay_days = 0

            job_id, schedule = await self.crawl_manager.run_delete_replica_job(
                oid=str(org.id),
                replica_storage=replica_ref,
                replica_file_path=replica_file_path,
                replica_endpoint=replica_endpoint,
                delay_days=delay_days,
                existing_job_id=existing_job_id,
            )

            if existing_job_id:
                job = await self.get_background_job(existing_job_id, org.id)
                delete_replica_job = cast(DeleteReplicaJob, job)
                previous_attempt = {
                    "started": delete_replica_job.started,
                    "finished": delete_replica_job.finished,
                }
                if delete_replica_job.previousAttempts:
                    delete_replica_job.previousAttempts.append(previous_attempt)
                else:
                    delete_replica_job.previousAttempts = [previous_attempt]
                delete_replica_job.started = dt_now()
                delete_replica_job.finished = None
                delete_replica_job.success = None
                delete_replica_job.schedule = None
            else:
                delete_replica_job = DeleteReplicaJob(
                    id=job_id,
                    oid=org.id,
                    started=dt_now(),
                    file_path=file.filename,
                    object_id=object_id,
                    object_type=object_type,
                    replica_storage=replica_ref,
                    schedule=schedule,
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": delete_replica_job.to_dict()}, upsert=True
            )

            return job_id

        # pylint: disable=broad-exception-caught
        except Exception as exc:
            logger.warning(
                "replica_deletion_job_start_failed",
                object_type=object_type,
                file=file,
                exc_info=True,
                oid=org.id,
                unstructured_message="warning: replica deletion job could not be "
                f"started for {object_type} {file}: {exc}",
            )
            return ""

    async def create_delete_org_files_jobs(self, org: Organization):
        """Create background jobs to delete files at org prefix

        Will create one job for primary storage and one job for each default
        replica location.
        """
        primary_storage_ref = self.storage_ops.get_default_primary()
        await self.create_delete_org_files_job(org, primary_storage_ref)

        for default_replica_ref in self.storage_ops.get_default_replicas():
            await self.create_delete_org_files_job(
                org, default_replica_ref, is_replica=True
            )

    async def create_delete_org_files_job(
        self,
        org: Organization,
        storage_ref: StorageRef,
        is_replica: bool = False,
        force_start_immediately: bool = False,
        existing_job_id: str | None = None,
    ) -> str:
        """Create background job to delete files at org prefix from storage"""
        job_logger = logger.bind(
            oid=org.id, storage_ref=storage_ref, existing_job_id=existing_job_id
        )

        try:
            s3_storage = self.storage_ops.get_default_s3_storage(storage_ref)
            storage_endpoint, bucket_suffix = self.strip_bucket(s3_storage.endpoint_url)

            org_files_prefix = f"{bucket_suffix}{org.id}/"
            job_logger.bind(org_files_prefix=org_files_prefix)

            delay_days = int(os.environ.get("REPLICA_DELETION_DELAY_DAYS", 0))
            if not is_replica or force_start_immediately:
                delay_days = 0

            job_logger.bind(org_files_prefix=org_files_prefix, delay_days=delay_days)

            job_id, schedule = await self.crawl_manager.run_delete_org_files_job(
                storage_ref=storage_ref,
                storage_endpoint=storage_endpoint,
                org_files_prefix=org_files_prefix,
                oid=str(org.id),
                delay_days=delay_days,
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                job = await self.get_background_job(existing_job_id)
                delete_org_files_job = cast(DeleteOrgFilesJob, job)
                previous_attempt = {
                    "started": delete_org_files_job.started,
                    "finished": delete_org_files_job.finished,
                }
                if delete_org_files_job.previousAttempts:
                    delete_org_files_job.previousAttempts.append(previous_attempt)
                else:
                    delete_org_files_job.previousAttempts = [previous_attempt]
                delete_org_files_job.started = dt_now()
                delete_org_files_job.finished = None
                delete_org_files_job.success = None
                delete_org_files_job.schedule = None
            else:
                delete_org_files_job = DeleteOrgFilesJob(
                    id=job_id,
                    oid=org.id,
                    started=dt_now(),
                    storage_ref=storage_ref,
                    is_replica=is_replica,
                    schedule=schedule,
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": delete_org_files_job.to_dict()}, upsert=True
            )

            job_logger.info("delete_org_files_job_started", job_id=job_id)

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception:
            job_logger.warning(
                "delete_org_files_job_start_failed",
                exc_info=True,
                existing_job_id=existing_job_id,
            )
            return ""

    async def create_copy_replicas_jobs(self):
        """Create background jobs to copy primary storage to each default replica location

        Note that this replicates default storages only, and not any org-specific
        custom storage, which is not yet fully supported by Browsertrix. When custom
        storage support is added, we will need to spin up additional copy jobs.

        Because rclone copy is only additive, these copy bucket jobs will ensure
        that all files in primary storage also exist in the configured replica
        locations without being able to delete any files from the replica location.
        """
        primary_storage_ref = self.storage_ops.get_default_primary()
        primary_storage = self.storage_ops.get_default_s3_storage(primary_storage_ref)
        primary_endpoint, primary_bucket_suffix = self.strip_bucket(
            primary_storage.endpoint_url
        )

        for default_replica_ref in self.storage_ops.get_default_replicas():
            await self.create_copy_replicas_job(
                primary_storage_ref,
                primary_endpoint,
                primary_bucket_suffix,
                default_replica_ref,
            )

    async def create_copy_replicas_job(
        self,
        primary_storage_ref: StorageRef,
        primary_endpoint: str,
        primary_bucket_suffix: str,
        replica_ref: StorageRef,
        existing_job_id: str | None = None,
    ) -> str:
        """Create background job to copy contents of bucket to replica location"""
        replica_logger = logger.bind(
            primary_storage=primary_storage_ref, replica_storage=replica_ref
        )

        try:
            replica_storage = self.storage_ops.get_default_s3_storage(replica_ref)
            replica_endpoint, replica_bucket_suffix = self.strip_bucket(
                replica_storage.endpoint_url
            )

            job_id = await self.crawl_manager.run_copy_replicas_job(
                primary_storage=primary_storage_ref,
                replica_storage=replica_ref,
                primary_endpoint=primary_endpoint,
                primary_bucket_suffix=primary_bucket_suffix,
                replica_endpoint=replica_endpoint,
                replica_bucket_suffix=replica_bucket_suffix,
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                copy_replicas_job = await self.get_background_job(existing_job_id)
                previous_attempt = {
                    "started": copy_replicas_job.started,
                    "finished": copy_replicas_job.finished,
                }
                if copy_replicas_job.previousAttempts:
                    copy_replicas_job.previousAttempts.append(previous_attempt)
                else:
                    copy_replicas_job.previousAttempts = [previous_attempt]
                copy_replicas_job.started = dt_now()
                copy_replicas_job.finished = None
                copy_replicas_job.success = None
            else:
                copy_replicas_job = CopyReplicasJob(
                    id=job_id,
                    started=dt_now(),
                    replica_storage=replica_ref,
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": copy_replicas_job.to_dict()}, upsert=True
            )

            replica_logger.info("copy_replicas_job_started", job_id=job_id)

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception:
            replica_logger.warning(
                "copy_replicas_job_start_failed",
                exc_info=True,
                existing_job_id=existing_job_id,
            )
            return ""

    async def create_delete_org_job(
        self,
        org: Organization,
        existing_job_id: str | None = None,
    ) -> str | None:
        """Create background job to delete org and its data"""

        try:
            job_id = await self.crawl_manager.run_delete_org_job(
                oid=str(org.id),
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                delete_org_job = await self.get_background_job(existing_job_id, org.id)
                previous_attempt = {
                    "started": delete_org_job.started,
                    "finished": delete_org_job.finished,
                }
                if delete_org_job.previousAttempts:
                    delete_org_job.previousAttempts.append(previous_attempt)
                else:
                    delete_org_job.previousAttempts = [previous_attempt]
                delete_org_job.started = dt_now()
                delete_org_job.finished = None
                delete_org_job.success = None
            else:
                delete_org_job = DeleteOrgJob(
                    id=job_id,
                    oid=org.id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": delete_org_job.to_dict()}, upsert=True
            )

            # Prevent new crawls and uploads while the org is being deleted,
            # unless the org is already read only for another reason
            if not org.readOnly:
                await self.org_ops.update_read_only(org, True, REASON_DELETING)

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception as exc:
            # pylint: disable=raise-missing-from
            logger.warning(
                "delete_org_job_start_failed",
                oid=org.id,
                existing_job_id=existing_job_id,
                exc_info=True,
                unstructured_message=f"warning: delete org job could not be started: {exc}",
            )
            return None

    async def create_recalculate_org_stats_job(
        self,
        org: Organization,
        existing_job_id: str | None = None,
    ) -> str | None:
        """Create background job to recalculate org stats"""

        try:
            job_id = await self.crawl_manager.run_recalculate_org_stats_job(
                oid=str(org.id),
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                recalculate_job = await self.get_background_job(existing_job_id, org.id)
                previous_attempt = {
                    "started": recalculate_job.started,
                    "finished": recalculate_job.finished,
                }
                if recalculate_job.previousAttempts:
                    recalculate_job.previousAttempts.append(previous_attempt)
                else:
                    recalculate_job.previousAttempts = [previous_attempt]
                recalculate_job.started = dt_now()
                recalculate_job.finished = None
                recalculate_job.success = None
            else:
                recalculate_job = RecalculateOrgStatsJob(
                    id=job_id,
                    oid=org.id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": recalculate_job.to_dict()}, upsert=True
            )

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception as exc:
            # pylint: disable=raise-missing-from
            logger.warning(
                "recalculate_org_stats_job_start_failed",
                exc_info=True,
                oid=org.id,
                existing_job_id=existing_job_id,
                unstructured_message="warning: recalculate org stats job could "
                f"not be started: {exc}",
            )
            return None

    async def create_re_add_org_pages_job(
        self,
        oid: UUID,
        crawl_type: str | None = None,
        crawl_id: str | None = None,
        existing_job_id: str | None = None,
    ):
        """Create job to (re)add all pages in an org, optionally filtered by crawl type"""

        try:
            job_id = await self.crawl_manager.run_re_add_org_pages_job(
                oid=str(oid),
                crawl_type=crawl_type,
                crawl_id=crawl_id,
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                readd_pages_job = await self.get_background_job(existing_job_id, oid)
                previous_attempt = {
                    "started": readd_pages_job.started,
                    "finished": readd_pages_job.finished,
                }
                if readd_pages_job.previousAttempts:
                    readd_pages_job.previousAttempts.append(previous_attempt)
                else:
                    readd_pages_job.previousAttempts = [previous_attempt]
                readd_pages_job.started = dt_now()
                readd_pages_job.finished = None
                readd_pages_job.success = None
            else:
                readd_pages_job = ReAddOrgPagesJob(
                    id=job_id,
                    oid=oid,
                    crawl_type=crawl_type,
                    crawl_id=crawl_id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": readd_pages_job.to_dict()}, upsert=True
            )

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception as exc:
            # pylint: disable=raise-missing-from
            logger.warning(
                "readd_org_pages_job_start_failed",
                exc_info=True,
                oid=oid,
                unstructured_message=f"warning: re-add org pages job could not be started: {exc}",
            )
            return None

    async def create_optimize_crawl_pages_job(
        self,
        existing_job_id: str | None = None,
    ):
        """Create job to optimize crawl pages"""

        try:
            job_id = await self.crawl_manager.run_optimize_pages_job(
                existing_job_id=existing_job_id, scale=self.migration_jobs_scale
            )
            if existing_job_id:
                optimize_pages_job = await self.get_background_job(existing_job_id)
                previous_attempt = {
                    "started": optimize_pages_job.started,
                    "finished": optimize_pages_job.finished,
                }
                if optimize_pages_job.previousAttempts:
                    optimize_pages_job.previousAttempts.append(previous_attempt)
                else:
                    optimize_pages_job.previousAttempts = [previous_attempt]
                optimize_pages_job.started = dt_now()
                optimize_pages_job.finished = None
                optimize_pages_job.success = None
            else:
                optimize_pages_job = OptimizePagesJob(
                    id=job_id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": optimize_pages_job.to_dict()}, upsert=True
            )

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception as exc:
            # pylint: disable=raise-missing-from
            logger.warning(
                "optimize_pages_job_start_failed",
                exc_info=True,
                unstructured_message=f"warning: optimize pages job could not be started: {exc}",
            )
            return None

    async def create_update_collection_stats_job(
        self,
        oid: UUID,
        collection_id: UUID,
        existing_job_id: str | None = None,
    ):
        """Create job to update collection stats"""
        try:
            job_id = await self.crawl_manager.run_update_coll_stats_job(
                oid=str(oid),
                collection_id=str(collection_id),
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                update_coll_job = await self.get_background_job(existing_job_id)
                previous_attempt = {
                    "started": update_coll_job.started,
                    "finished": update_coll_job.finished,
                }
                if update_coll_job.previousAttempts:
                    update_coll_job.previousAttempts.append(previous_attempt)
                else:
                    update_coll_job.previousAttempts = [previous_attempt]
                update_coll_job.started = dt_now()
                update_coll_job.finished = None
                update_coll_job.success = None
            else:
                update_coll_job = UpdateCollStatsJob(
                    id=job_id,
                    oid=oid,
                    collection_id=collection_id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": update_coll_job.to_dict()}, upsert=True
            )

            return job_id
        # pylint: disable=broad-exception-caught
        except Exception as exc:
            # pylint: disable=raise-missing-from
            logger.warning(
                "update_collection_stats_job_start_failed",
                exc_info=True,
                oid=oid,
                unstructured_message="warning: update collection stats job could "
                f"not be started: {exc}",
            )
            return None

    async def create_postprocess_upload_job(
        self,
        oid: UUID,
        crawl_id: str,
        existing_job_id: str | None = None,
    ):
        """Create job to post-process uploaded crawl"""

        pp_logger = logger.bind(
            crawl_id=crawl_id, oid=oid, existing_job_id=existing_job_id
        )
        try:
            job_id = await self.crawl_manager.run_postprocess_upload_job(
                oid=str(oid),
                crawl_id=crawl_id,
                existing_job_id=existing_job_id,
            )
            if existing_job_id:
                postprocess_job = await self.get_background_job(existing_job_id)
                previous_attempt = {
                    "started": postprocess_job.started,
                    "finished": postprocess_job.finished,
                }
                if postprocess_job.previousAttempts:
                    postprocess_job.previousAttempts.append(previous_attempt)
                else:
                    postprocess_job.previousAttempts = [previous_attempt]
                postprocess_job.started = dt_now()
                postprocess_job.finished = None
                postprocess_job.success = None
            else:
                postprocess_job = PostProcessUploadJob(
                    id=job_id,
                    oid=oid,
                    crawl_id=crawl_id,
                    started=dt_now(),
                )

            await self.jobs.find_one_and_update(
                {"_id": job_id}, {"$set": postprocess_job.to_dict()}, upsert=True
            )

            return job_id
        except FailToCreateError as exc:
            # If the job already exists (e.g. it was dispatched concurrently
            # by the stuck-upload cron job), the existing job will do the
            # work, so treat this as success. The winning creator owns the
            # database record, so there's nothing to update here.
            if any(e.status == 409 for e in exc.api_exceptions):
                pp_logger.warning("postprocess_upload_job_already_exists")
                return existing_job_id or f"postprocess-upload-{crawl_id}"
            pp_logger.exception(
                "postprocess_upload_job_failed",
            )
            return None
        # pylint: disable=broad-exception-caught
        except Exception:
            pp_logger.exception(
                "postprocess_upload_job_failed",
            )
            return None

    async def ensure_cron_jobs_exist(self):
        """Ensure periodic background cron jobs exist"""
        await self.crawl_manager.ensure_cleanup_seed_file_cron_job_exists()
        await self.crawl_manager.ensure_retry_stuck_uploads_cron_job_exists()
        await self.crawl_manager.ensure_file_replication_cron_job_exists(
            bool(self.storage_ops.get_default_replicas())
        )

    # pylint: disable=too-many-branches
    async def job_finished(
        self,
        job_id: str,
        job_type: str,
        success: bool,
        finished: datetime,
        started: datetime | None = None,
        oid: UUID | None = None,
    ) -> None:
        """Update job as finished, including
        job-specific task handling"""

        # For periodic cron jobs, no database record will exist for each
        # run before this point, so create it here
        if job_type in (
            BgJobType.CLEANUP_SEED_FILES,
            BgJobType.RETRY_STUCK_UPLOADS,
            BgJobType.REPLICATE_FILES_CRON,
        ):
            if not started:
                started = finished
            if job_type == BgJobType.CLEANUP_SEED_FILES:
                cron_job: BackgroundJob = CleanupSeedFilesJob(
                    id=f"seed-files-{secrets.token_hex(5)}",
                    started=started,
                    finished=finished,
                    success=success,
                )
            elif job_type == BgJobType.REPLICATE_FILES_CRON:
                cron_job = ReplicateFilesCronJob(
                    id=f"replicate-cron-{secrets.token_hex(5)}",
                    started=started,
                    finished=finished,
                    success=success,
                )
            else:
                cron_job = RetryStuckUploadsJob(
                    id=f"stuck-uploads-{secrets.token_hex(5)}",
                    started=started,
                    finished=finished,
                    success=success,
                )
            await self.jobs.insert_one(cron_job.to_dict())
            if not success:
                await self._send_bg_job_failure_email(cron_job, finished)
            return

        # If org has been successfully deleted in job, delete k8s resources
        # associated with this org's crawls and profiles. Notably, we don't
        # remove k8s resources related to jobs at this point to not interfere
        # with file deletion jobs that may still be ongoing or scheduled to run
        # after the replica deletion delay at this point.
        if job_type == BgJobType.DELETE_ORG and oid and success:
            await self.crawl_manager.delete_k8s_resources_for_org(str(oid))

        # If org deletion failed, the org still exists, so unlock it
        if job_type == BgJobType.DELETE_ORG and oid and not success:
            org = await self.org_ops.get_org_by_id(oid)
            await self.org_ops.update_read_only(org, False, "", REASON_DELETING)

        job = await self.get_background_job(job_id)
        if job.finished:
            logger.debug(
                "job_already_updated",
                job_id=job.id,
                oid=oid,
                job_type=job_type,
                success=job.success,
                finished=job.finished,
            )
            return

        if job.type != job_type:
            raise HTTPException(status_code=400, detail="invalid_job_type")

        if job_type in (BgJobType.DELETE_REPLICA, BgJobType.DELETE_ORG_FILES):
            if job_type == BgJobType.DELETE_REPLICA:
                cast_job: DeleteReplicaJob | DeleteOrgFilesJob = cast(
                    DeleteReplicaJob, job
                )
            else:
                cast_job = cast(DeleteOrgFilesJob, job)
            await self.handle_delete_replica_files_job_finished(cast_job)

        await self.jobs.find_one_and_update(
            {"_id": job_id, "oid": oid},
            {"$set": {"success": success, "finished": finished}},
        )

        if not success:
            await self._send_bg_job_failure_email(job, finished)

    async def _send_bg_job_failure_email(self, job: BackgroundJob, finished: datetime):
        email_logger = logger.bind(job_id=job.id, oid=job.oid)

        email_logger.info(
            "bg_job_failed_sending_email",
            unstructured_message=f"Background job {job.id} failed, sending email to superuser",
        )
        try:
            superuser = await self.user_manager.get_superuser()
            org = None
            if job.oid:
                org = await self.org_ops.get_org_by_id(job.oid)

            run_async_task(
                self.email.send_background_job_failed(
                    job, finished, superuser.email, org
                )
            )
        # pylint: disable=broad-exception-caught
        except Exception as err:
            email_logger.exception(
                "bg_job_failure_email_failed",
                unstructured_message=f"Error sending bg job failure email for job {job.id}: {err}",
            )

    async def get_background_job(
        self, job_id: str, oid: UUID | None = None
    ) -> (
        CreateReplicaJob
        | DeleteReplicaJob
        | DeleteOrgJob
        | RecalculateOrgStatsJob
        | ReAddOrgPagesJob
        | OptimizePagesJob
        | CleanupSeedFilesJob
        | UpdateCollStatsJob
        | PostProcessUploadJob
        | RetryStuckUploadsJob
        | ReplicateFilesCronJob
        | CopyReplicasJob
        | DeleteOrgFilesJob
    ):
        """Get background job"""
        query: dict[str, object] = {"_id": job_id}
        if oid:
            query["oid"] = oid

        res = await self.jobs.find_one(query)
        if not res:
            logger.error("job_not_found", job_id=job_id, oid=oid)
            raise HTTPException(status_code=404, detail="job_not_found")

        return self._get_job_by_type_from_data(res)

    # pylint: disable=too-many-return-statements, too-many-branches
    def _get_job_by_type_from_data(self, data: dict[str, object]):
        """convert dict to propert background job type"""
        if data["type"] == BgJobType.CREATE_REPLICA:
            return CreateReplicaJob.from_dict(data)

        if data["type"] == BgJobType.DELETE_REPLICA:
            return DeleteReplicaJob.from_dict(data)

        if data["type"] == BgJobType.RECALCULATE_ORG_STATS:
            return RecalculateOrgStatsJob.from_dict(data)

        if data["type"] == BgJobType.READD_ORG_PAGES:
            return ReAddOrgPagesJob.from_dict(data)

        if data["type"] == BgJobType.OPTIMIZE_PAGES:
            return OptimizePagesJob.from_dict(data)

        if data["type"] == BgJobType.CLEANUP_SEED_FILES:
            return CleanupSeedFilesJob.from_dict(data)

        if data["type"] == BgJobType.UPDATE_COLL_STATS:
            return UpdateCollStatsJob.from_dict(data)

        if data["type"] == BgJobType.POSTPROCESS_UPLOAD:
            return PostProcessUploadJob.from_dict(data)

        if data["type"] == BgJobType.RETRY_STUCK_UPLOADS:
            return RetryStuckUploadsJob.from_dict(data)

        if data["type"] == BgJobType.REPLICATE_FILES_CRON:
            return ReplicateFilesCronJob.from_dict(data)

        if data["type"] == BgJobType.COPY_REPLICAS:
            return CopyReplicasJob.from_dict(data)

        if data["type"] == BgJobType.DELETE_ORG:
            return DeleteOrgJob.from_dict(data)

        if data["type"] == BgJobType.DELETE_ORG_FILES:
            return DeleteOrgFilesJob.from_dict(data)

        logger.error("unhandled_background_job_type", type=data["type"], data=data)
        raise ValueError(f"Unhandled background job type: {data['type']}")

    async def list_background_jobs(
        self,
        org: Organization | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        page: int = 1,
        success: bool | None = None,
        job_type: str | None = None,
        sort_by: str | None = None,
        sort_direction: int | None = -1,
    ) -> tuple[list[BackgroundJob], int]:
        """List all background jobs"""
        # pylint: disable=duplicate-code
        # Zero-index page for query
        page = page - 1
        skip = page_size * page

        query: dict[str, object] = {}

        if org:
            query["oid"] = org.id

        if success in (True, False):
            query["success"] = success

        if job_type:
            query["type"] = job_type

        aggregate = [{"$match": query}]

        if sort_by:
            SORT_FIELDS = ("success", "type", "started", "finished")
            if sort_by not in SORT_FIELDS:
                raise HTTPException(status_code=400, detail="invalid_sort_by")
            if sort_direction not in (1, -1):
                raise HTTPException(status_code=400, detail="invalid_sort_direction")

            aggregate.extend([{"$sort": {sort_by: sort_direction}}])

        aggregate.extend(
            [
                {
                    "$facet": {
                        "items": [
                            {"$skip": skip},
                            {"$limit": page_size},
                        ],
                        "total": [{"$count": "count"}],
                    }
                },
            ]
        )

        # Get total
        cursor = self.jobs.aggregate(aggregate)
        results = await cursor.to_list(length=1)
        result = results[0]
        items = result["items"]

        try:
            total = int(result["total"][0]["count"])
        except (IndexError, ValueError):
            total = 0

        jobs = [self._get_job_by_type_from_data(data) for data in items]

        return jobs, total

    async def get_replica_job_file(
        self, job: CreateReplicaJob | DeleteReplicaJob, org: Organization
    ) -> BaseFile:
        """Return file from replica job"""
        try:
            if job.object_type == "profile":
                profile = await self.profile_ops.get_profile(UUID(job.object_id), org)
                assert profile.resource
                return BaseFile(**profile.resource.dict())

            item_res = await self.base_crawl_ops.get_base_crawl(job.object_id, org)
            matching_file = [f for f in item_res.files if f.filename == job.file_path][
                0
            ]
            return matching_file
        # pylint: disable=broad-exception-caught, raise-missing-from
        except Exception:
            raise HTTPException(status_code=404, detail="file_not_found")

    async def retry_background_job(self, job_id: str, org: Organization | None = None):
        """Retry background job"""
        job = await self.get_background_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="job_not_found")

        if not job.finished:
            raise HTTPException(status_code=400, detail="job_not_finished")

        if job.success:
            raise HTTPException(status_code=400, detail="job_already_succeeded")

        if org:
            return await self.retry_org_background_job(job, org)

        if job.type == BgJobType.OPTIMIZE_PAGES:
            await self.create_optimize_crawl_pages_job(
                existing_job_id=job_id,
            )
            return {"success": True}

        if job.type == BgJobType.COPY_REPLICAS:
            job = cast(CopyReplicasJob, job)

            primary_storage_ref = self.storage_ops.get_default_primary()
            primary_storage = self.storage_ops.get_default_s3_storage(
                primary_storage_ref
            )
            primary_endpoint, primary_bucket_suffix = self.strip_bucket(
                primary_storage.endpoint_url
            )

            await self.create_copy_replicas_job(
                primary_storage_ref,
                primary_endpoint,
                primary_bucket_suffix,
                job.replica_storage,
                existing_job_id=job_id,
            )
            return {"success": True}

        return {"success": False}

    async def retry_org_background_job(
        self, job: BackgroundJob, org: Organization
    ) -> dict[str, bool | str | None]:
        """Retry background job specific to one org"""
        if job.type == BgJobType.CREATE_REPLICA:
            raise HTTPException(
                status_code=400, detail="create_replica_job_retry_no_longer_supported"
            )

        if job.type in (BgJobType.CLEANUP_SEED_FILES, BgJobType.REPLICATE_FILES_CRON):
            raise HTTPException(status_code=400, detail="cron_job_retry_not_supported")

        if job.type in (BgJobType.COPY_REPLICAS, BgJobType.OPTIMIZE_PAGES):
            raise HTTPException(
                status_code=400, detail="non_org_specific_job_retry_not_supported"
            )

        if job.type == BgJobType.DELETE_REPLICA:
            job = cast(DeleteReplicaJob, job)
            file = await self.get_replica_job_file(job, org)
            await self.create_delete_replica_job(
                org,
                file,
                job.object_id,
                job.object_type,
                job.replica_storage,
                force_start_immediately=True,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.DELETE_ORG:
            job = cast(DeleteOrgJob, job)
            await self.create_delete_org_job(
                org,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.RECALCULATE_ORG_STATS:
            job = cast(RecalculateOrgStatsJob, job)
            await self.create_recalculate_org_stats_job(
                org,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.READD_ORG_PAGES:
            job = cast(ReAddOrgPagesJob, job)
            await self.create_re_add_org_pages_job(
                org.id,
                job.crawl_type,
                job.crawl_id,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.UPDATE_COLL_STATS:
            job = cast(UpdateCollStatsJob, job)
            await self.create_update_collection_stats_job(
                org.id,
                job.collection_id,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.POSTPROCESS_UPLOAD:
            job = cast(PostProcessUploadJob, job)
            await self.create_postprocess_upload_job(
                job.oid,
                job.crawl_id,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type == BgJobType.DELETE_ORG_FILES:
            job = cast(DeleteOrgFilesJob, job)
            await self.create_delete_org_files_job(
                org,
                job.storage_ref,
                job.is_replica,
                force_start_immediately=True,
                existing_job_id=job.id,
            )
            return {"success": True}

        if job.type in (BgJobType.CLEANUP_SEED_FILES, BgJobType.REPLICATE_FILES_CRON):
            raise HTTPException(status_code=400, detail="cron_job_retry_not_supported")

        return {"success": False}

    async def retry_failed_org_background_jobs(
        self, org: Organization
    ) -> dict[str, bool | str | None]:
        """Retry all failed background jobs in an org"""
        async for job in self.jobs.find({"oid": org.id, "success": False}):
            run_async_task(self.retry_background_job(job["_id"], org))
        return {"success": True}

    async def retry_all_failed_background_jobs(
        self,
    ) -> dict[str, bool | str | None]:
        """Retry all failed background jobs from all orgs"""
        async for job in self.jobs.find({"success": False}):
            org = None
            if job.get("oid"):
                org = await self.org_ops.get_org_by_id(job["oid"])
            run_async_task(self.retry_background_job(job["_id"], org))
        return {"success": True}


# ============================================================================
# pylint: disable=too-many-arguments, too-many-locals, invalid-name, fixme
def init_background_jobs_api(
    app,
    mdb,
    email,
    user_manager,
    org_ops,
    crawl_manager,
    storage_ops,
    user_dep: Callable[[str], AsyncGenerator[User, None]],
):
    """init background jobs system"""
    # pylint: disable=invalid-name

    ops = BackgroundJobOps(
        mdb, email, user_manager, org_ops, crawl_manager, storage_ops
    )

    router = ops.router

    # org_owner_dep = org_ops.org_owner_dep
    org_crawl_dep = org_ops.org_crawl_dep

    @router.get(
        "/{job_id}",
        response_model=AnyJob,
    )
    async def get_org_background_job(
        job_id: str,
        org: Organization = Depends(org_crawl_dep),
    ):
        """Retrieve information for background job"""
        return await ops.get_background_job(job_id, org.id)

    @app.get("/orgs/all/jobs/{job_id}", response_model=AnyJob, tags=["jobs"])
    async def get_background_job_all_orgs(job_id: str, user: User = Depends(user_dep)):
        """Get background job from any org"""
        if not user.is_superuser:
            raise HTTPException(status_code=403, detail="Not Allowed")

        return await ops.get_background_job(job_id)

    @app.post(
        "/orgs/all/jobs/{job_id}/retry", response_model=SuccessResponse, tags=["jobs"]
    )
    async def retry_background_job_no_org(job_id: str, user: User = Depends(user_dep)):
        """Retry backgound job that doesn't belong to an org, e.g. migration job"""
        if not user.is_superuser:
            raise HTTPException(status_code=403, detail="Not Allowed")

        job = await ops.get_background_job(job_id)

        org = None
        if job.oid:
            org = await ops.org_ops.get_org_by_id(job.oid)

        return await ops.retry_background_job(job_id, org)

    @app.post(
        "/orgs/all/jobs/migrateCrawls", response_model=SuccessResponseId, tags=["jobs"]
    )
    async def create_migrate_crawls_job(job_id: str, user: User = Depends(user_dep)):
        """Launch background job to migrate all crawls to v2 with optimized pages"""
        if not user.is_superuser:
            raise HTTPException(status_code=403, detail="Not Allowed")

        job_id = await ops.create_optimize_crawl_pages_job()

        return {"success": True, "id": job_id}

    @router.post("/{job_id}/retry", response_model=SuccessResponse, tags=["jobs"])
    async def retry_org_background_job(
        job_id: str,
        org: Organization = Depends(org_crawl_dep),
    ):
        """Retry background job"""
        return await ops.retry_background_job(job_id, org)

    @app.post(
        "/orgs/all/jobs/retryFailed", response_model=SuccessResponse, tags=["jobs"]
    )
    async def retry_all_failed_background_jobs(user: User = Depends(user_dep)):
        """Retry failed background jobs from all orgs"""
        if not user.is_superuser:
            raise HTTPException(status_code=403, detail="Not Allowed")

        return await ops.retry_all_failed_background_jobs()

    @router.post("/retryFailed", response_model=SuccessResponse, tags=["jobs"])
    async def retry_failed_org_background_jobs(
        org: Organization = Depends(org_crawl_dep),
    ):
        """Retry failed background jobs"""
        return await ops.retry_failed_org_background_jobs(org)

    @app.get(
        "/orgs/all/jobs", response_model=PaginatedBackgroundJobResponse, tags=["jobs"]
    )
    async def list_all_background_jobs(
        pageSize: int = DEFAULT_PAGE_SIZE,
        page: int = 1,
        success: bool | None = None,
        jobType: str | None = None,
        sortBy: str | None = None,
        sortDirection: int | None = -1,
        user: User = Depends(user_dep),
    ):
        """Retrieve paginated list of background jobs"""
        if not user.is_superuser:
            raise HTTPException(status_code=403, detail="Not Allowed")

        jobs, total = await ops.list_background_jobs(
            org=None,
            page_size=pageSize,
            page=page,
            success=success,
            job_type=jobType,
            sort_by=sortBy,
            sort_direction=sortDirection,
        )
        return paginated_format(jobs, total, page, pageSize)

    @router.get("", response_model=PaginatedBackgroundJobResponse, tags=["jobs"])
    async def list_background_jobs(
        org: Organization = Depends(org_crawl_dep),
        pageSize: int = DEFAULT_PAGE_SIZE,
        page: int = 1,
        success: bool | None = None,
        jobType: str | None = None,
        sortBy: str | None = None,
        sortDirection: int | None = -1,
    ):
        """Retrieve paginated list of background jobs"""
        jobs, total = await ops.list_background_jobs(
            org=org,
            page_size=pageSize,
            page=page,
            success=success,
            job_type=jobType,
            sort_by=sortBy,
            sort_direction=sortDirection,
        )
        return paginated_format(jobs, total, page, pageSize)

    org_ops.router.include_router(router)

    return ops
