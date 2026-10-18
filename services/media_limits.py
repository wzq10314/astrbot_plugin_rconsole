"""Finite per-file media limits and bounded ancillary runtime budgets.

No networking, cache removal, state writes, or account data is handled here.
The 200 MiB ceiling applies to each downloaded or sent media file; aggregate
budgets allow a cover image, split tracks, and a merged output to coexist.
"""

MIB = 1024 * 1024
MAX_MEDIA_MIB = 200


def media_limit_bytes(size_mib: int) -> int:
    if type(size_mib) is not int or size_mib < 1:
        raise ValueError('媒体大小上限必须为正整数')
    return min(size_mib, MAX_MEDIA_MIB) * MIB


def send_budget_bytes(size_mib: int) -> int:
    """Cumulative response allowance, not a relaxed per-file limit."""
    maximum = media_limit_bytes(size_mib)
    return max(128 * MIB, 2 * maximum + 16 * MIB)


def disk_budgets_bytes(size_mib: int) -> tuple[int, int]:
    """Return (largest_file, runtime_total), both always finite.

    200 MiB video + audio + merged output + one retry partial may overlap.
    Existing unrelated runtime cache still counts; nothing is auto-deleted.
    """
    maximum = media_limit_bytes(size_mib)
    return max(256 * MIB, maximum + 16 * MIB), max(512 * MIB, 4 * maximum + 128 * MIB)
