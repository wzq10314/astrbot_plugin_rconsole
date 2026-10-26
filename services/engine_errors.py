"""Static adapter errors; never retain exception text, URLs or response bodies."""
import asyncio
import re
from .models import MediaError

_MESSAGES = {
    'AdapterSendTimeout': '消息发送回执超时，结果可能已送达；本次不自动重复发送，请先查看聊天记录。',
    'AdapterSendError': '消息发送结果未确认，结果可能已送达；本次不自动重复发送，请先查看聊天记录。',
    'AdapterSendRejected': '消息发送被平台拒绝；本次不自动重复发送，请检查协议端状态。',
    'AdapterMediaError': '发送内容准备失败，尚未提交消息。',
}
ADAPTER_ERROR_CODES = frozenset(_MESSAGES)
# Only anchored, recognizable failure signatures. Do not search a response
# body, URL or arbitrary embedded text for Timeout/NTEvent.
_TIMEOUT_PREFIX = re.compile(
    r'^(?:timeout(?:error)?(?:\s*:|\s*$)|'
    r'(?:request|operation|send(?:msg)?|socket|connection|read|write|response)'
    r'\s+timed\s+out(?:\s*$|[.!:]))', re.IGNORECASE)
_NTEVENT_PREFIX = re.compile(
    r'^NTEvent\s+serviceAndMethod:[A-Za-z0-9_./]+\s+'
    r'ListenerName:[A-Za-z0-9_./]+\s+(?:timeout|timed\s+out)(?:\s*$|[.!:])',
    re.IGNORECASE)
_SAFE_FATAL_TOKEN = re.compile(r'[A-Za-z][A-Za-z0-9_]{0,47}')


class AdapterError(MediaError):
    """A safe category, not a retry authorization or delivery receipt."""
    def __init__(self, code):
        self.code = code if isinstance(code, str) and code in ADAPTER_ERROR_CODES else 'AdapterSendError'
        self.delivery = 'not_sent' if self.code == 'AdapterMediaError' else 'unknown'
        self.message = _MESSAGES[self.code]
        super().__init__(self.message)


def _is_send_timeout(exc):
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return True
    # Bounded ephemeral inspection; this string is never returned or stored.
    try:
        text = str(exc)[:4096].strip()
    except Exception:
        return False
    return bool(_TIMEOUT_PREFIX.match(text) or _NTEVENT_PREFIX.match(text))


def adapter_error(exc, stage='send', rejected=False):
    """Classify without exposing a body. stage='prepare' means no send entered.

    Once a platform call is entered, rejection and timeout both remain unknown;
    no classification here authorizes a resend. Cancellation always propagates.
    """
    if not isinstance(exc, BaseException):
        raise TypeError('adapter_error requires an exception')
    if isinstance(exc, asyncio.CancelledError) or not isinstance(exc, Exception):
        raise exc
    if isinstance(exc, AdapterError):
        return exc
    if stage == 'prepare':
        return AdapterError('AdapterMediaError')
    if rejected:
        return AdapterError('AdapterSendRejected')
    return AdapterError('AdapterSendTimeout' if _is_send_timeout(exc) else 'AdapterSendError')


def fatal_message(code):
    """Static adapter hint, otherwise the safe-token-only legacy fallback."""
    if isinstance(code, str) and code in ADAPTER_ERROR_CODES:
        return _MESSAGES[code]
    token = code if isinstance(code, str) and _SAFE_FATAL_TOKEN.fullmatch(code) else 'Error'
    return '解析核心运行失败（' + token + '），请运行 #rtools engine 检查依赖。'
