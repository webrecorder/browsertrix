"""Unit tests for multipart upload part sizes in StorageOps"""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from btrixcloud import storages
from btrixcloud.models import (
    MAX_UPLOAD_PART_SIZE,
    MIN_UPLOAD_PART_SIZE,
    S3_MAX_UPLOAD_PARTS,
)
from btrixcloud.storages import StorageOps, get_max_upload_size, get_upload_part_size


def test_part_size_starts_at_min_and_doubles():
    """parts start at min_size, then the size doubles every step"""
    assert get_upload_part_size(1, MIN_UPLOAD_PART_SIZE) == MIN_UPLOAD_PART_SIZE
    assert get_upload_part_size(1000, MIN_UPLOAD_PART_SIZE) == MIN_UPLOAD_PART_SIZE
    assert get_upload_part_size(1001, MIN_UPLOAD_PART_SIZE) == 2 * MIN_UPLOAD_PART_SIZE
    assert get_upload_part_size(2001, MIN_UPLOAD_PART_SIZE) == 4 * MIN_UPLOAD_PART_SIZE


def test_part_size_is_capped():
    """part size never goes over MAX_UPLOAD_PART_SIZE"""
    assert (
        get_upload_part_size(S3_MAX_UPLOAD_PARTS, MIN_UPLOAD_PART_SIZE)
        == MAX_UPLOAD_PART_SIZE
    )


def test_min_size_above_cap_is_kept():
    """a caller asking for parts larger than the cap still gets them"""
    big = 2 * MAX_UPLOAD_PART_SIZE
    assert get_upload_part_size(1, big) == big
    assert get_upload_part_size(5000, big) == big


def test_max_upload_size(monkeypatch):
    """upload limit for the default and a raised maximum part size"""
    # 10+20+40+80 GB for parts 1-4,000, then 6,000 parts of 100 MB
    assert get_max_upload_size(MIN_UPLOAD_PART_SIZE) == 750 * 10**9

    monkeypatch.setattr(storages, "MAX_UPLOAD_PART_SIZE", 600000000)
    # 10+20+40+80+160+320 GB for parts 1-6,000, then 4,000 parts of 600 MB
    assert get_max_upload_size(MIN_UPLOAD_PART_SIZE) == 3030 * 10**9


async def run_upload(monkeypatch, chunks):
    """run do_upload_multipart on chunks with tiny parts, return the S3 client"""
    monkeypatch.setattr(storages, "UPLOAD_PART_SIZE_STEP", 2)
    monkeypatch.setattr(storages, "MAX_UPLOAD_PART_SIZE", 40)

    client = AsyncMock()
    client.create_multipart_upload.return_value = {"UploadId": "upload-id"}
    client.upload_part.return_value = {"ETag": "etag"}

    @asynccontextmanager
    async def get_s3_client(_storage):
        yield client, "bucket", "prefix/"

    fake_ops = SimpleNamespace(
        get_org_primary_storage=lambda _org: None, get_s3_client=get_s3_client
    )

    async def stream():
        for chunk in chunks:
            yield chunk

    assert await StorageOps.do_upload_multipart(
        fake_ops, SimpleNamespace(id="oid"), "file.wacz", stream(), 10
    )
    client.complete_multipart_upload.assert_awaited_once()
    client.abort_multipart_upload.assert_not_awaited()
    return client


def part_sizes(client):
    """sizes of the parts sent to S3, checking part numbers are 1, 2, 3..."""
    calls = client.upload_part.call_args_list
    assert [call.kwargs["PartNumber"] for call in calls] == list(
        range(1, len(calls) + 1)
    )
    return [len(call.kwargs["Body"]) for call in calls]


@pytest.mark.asyncio
async def test_do_upload_multipart_grows_parts(monkeypatch):
    """the upload loop sends growing parts and stops on the short last part"""
    client = await run_upload(monkeypatch, [b"x" * 10] * 25 + [b"x" * 5])
    # parts 1-2: 10, parts 3-4: 20, then capped at 40, last part short
    assert part_sizes(client) == [10, 10, 20, 20, 40, 40, 40, 40, 35]


@pytest.mark.asyncio
async def test_do_upload_multipart_part_boundary(monkeypatch):
    """a file ending on a part boundary sends no empty last part"""
    client = await run_upload(monkeypatch, [b"x" * 10] * 6)
    assert part_sizes(client) == [10, 10, 20, 20]


@pytest.mark.asyncio
async def test_do_upload_multipart_empty_file(monkeypatch):
    """an empty file still sends one part"""
    client = await run_upload(monkeypatch, [])
    assert part_sizes(client) == [0]
