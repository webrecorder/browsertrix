"""
Migration 0061 - Set billing interval on existing subscriptions
"""

import structlog

from btrixcloud.migrations import BaseMigration

logger: structlog.stdlib.BoundLogger = structlog.get_logger(__name__)

MIGRATION_VERSION = "0061"

DEFAULT_BILLING_INTERVAL = {"interval": "month", "count": 1}
YEARLY_BILLING_INTERVAL = {"interval": "year", "count": 1}


class Migration(BaseMigration):
    """Migration class."""

    # pylint: disable=unused-argument
    def __init__(self, mdb, **kwargs):
        super().__init__(mdb, migration_version=MIGRATION_VERSION)

        self.orgs = mdb["organizations"]
        self.subs = mdb["subscriptions"]

    async def migrate_up(self) -> None:
        """Perform migration up.

        Subscriptions created before billing intervals were tracked are either
        monthly or yearly, determined well enough by the presence of a `-yearly`
        suffix.
        """
        orgs_default_result = await self.orgs.update_many(
            {
                "subscription": {"$ne": None},
                "subscription.billingInterval": {"$exists": False},
                "subscription.planId": {"$not": {"$regex": "-yearly$"}},
            },
            {"$set": {"subscription.billingInterval": DEFAULT_BILLING_INTERVAL}},
        )
        logger.info(
            "org_subscription_default_billing_interval_set",
            modified_count=orgs_default_result.modified_count,
        )

        orgs_yearly_result = await self.orgs.update_many(
            {
                "subscription": {"$ne": None},
                "subscription.billingInterval": {"$exists": False},
                "subscription.planId": {"$regex": "-yearly$"},
            },
            {"$set": {"subscription.billingInterval": YEARLY_BILLING_INTERVAL}},
        )
        logger.info(
            "org_subscription_yearly_billing_interval_set",
            modified_count=orgs_yearly_result.modified_count,
        )

        # subscription event records use the Subscription* models, which
        # require a billing interval
        subs_default_result = await self.subs.update_many(
            {
                "type": {"$in": ["create", "import", "update"]},
                "billingInterval": {"$exists": False},
                "planId": {"$not": {"$regex": "-yearly$"}},
            },
            {"$set": {"billingInterval": DEFAULT_BILLING_INTERVAL}},
        )
        logger.info(
            "subscription_event_default_billing_interval_set",
            modified_count=subs_default_result.modified_count,
        )

        subs_yearly_result = await self.subs.update_many(
            {
                "type": {"$in": ["create", "import", "update"]},
                "billingInterval": {"$exists": False},
                "planId": {"$regex": "-yearly$"},
            },
            {"$set": {"billingInterval": YEARLY_BILLING_INTERVAL}},
        )
        logger.info(
            "subscription_event_yearly_billing_interval_set",
            modified_count=subs_yearly_result.modified_count,
        )
