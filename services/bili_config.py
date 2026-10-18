"""Bridge public Bilibili QN settings to the bundled engine's enum values.

The public ``bilibili_quality`` setting uses Bilibili QN values, whereas the
upstream ``biliResolution`` setting is an enum index. They are not interchangeable.
This helper touches neither credentials nor other upstream options.
"""
from collections.abc import Mapping


QN_TO_UPSTREAM_VALUE = {16: 10, 32: 9, 64: 8, 80: 6}
_LEGACY_VALUES = frozenset(range(11))


def _qn_value(value):
    if type(value) is not int or value not in QN_TO_UPSTREAM_VALUE:
        raise ValueError("bilibili_quality 只支持 16/32/64/80（360P/480P/720P/1080P）")
    return QN_TO_UPSTREAM_VALUE[value]


def apply_bilibili_quality(engine_config, settings, *, source_config=None):
    """Return a copied engine config with one unambiguous quality selection.

    Pass ``source_config`` as the effective input *before* ``load_config`` adds
    defaults. In file-config mode this means the parsed YAML mapping, not the
    WebUI wrapper. Without this input, settings itself is treated as the source.

    Explicit public QN wins over the legacy nested enum. An old source that
    only specifies ``upstream.biliResolution`` keeps its historical enum.
    If neither setting was explicit, the validated public default is used.
    """
    if not isinstance(engine_config, Mapping) or not isinstance(settings, Mapping):
        raise TypeError("画质配置必须为键值映射")
    source = settings if source_config is None else source_config
    if not isinstance(source, Mapping):
        raise TypeError("有效原始配置必须为键值映射")
    result = dict(engine_config)
    if "bilibili_quality" in source:
        # Read the exact source selection rather than an unrelated merged value.
        result["biliResolution"] = _qn_value(source["bilibili_quality"])
        return result

    upstream = source.get("upstream")
    if isinstance(upstream, Mapping) and "biliResolution" in upstream:
        legacy = upstream["biliResolution"]
        if type(legacy) is not int or legacy not in _LEGACY_VALUES:
            raise ValueError("upstream.biliResolution 必须为 0～10 的旧版画质索引")
        result["biliResolution"] = legacy
        return result

    result["biliResolution"] = _qn_value(settings.get("bilibili_quality", 32))
    return result
