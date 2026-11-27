import asyncio
import base64
from pathlib import Path
from ..services.models import MediaError
from .official import is_official, send_file, hint, send_segments


class OneBotSender:
    """Base64 payloads work across AstrBot/NapCat containers without shared paths."""
    def __init__(self, event, timeout=90):
        self.event, self.timeout = event, timeout

    async def text(self, message: str):
        if is_official(self.event):
            hint(self.event)
        await self.event.send(self.event.plain_result(message))

    async def _confirmed_segments(self, rows, *, forward=False):
        if is_official(self.event):
            async with asyncio.timeout(self.timeout):
                return await send_segments(self.event, rows)
        if self.event.get_platform_name() != 'aiocqhttp' or not hasattr(self.event, 'bot'):
            raise MediaError('消息发送目前仅支持 OneBot11/NapCat 或 QQ 官方。')
        group = self.event.get_group_id()
        params = {'group_id': int(group)} if group else {'user_id': int(self.event.get_sender_id())}
        self_id = getattr(self.event.message_obj, 'self_id', None)
        if self_id:
            params['self_id'] = self_id
        params['messages' if forward else 'message'] = rows
        action = ('send_group_' if group else 'send_private_') + ('forward_msg' if forward else 'msg')
        try:
            async with asyncio.timeout(self.timeout):
                reply = await self.event.bot.call_action(action, **params)
        except TimeoutError:
            raise MediaError('消息发送等待超时；请检查是否已收到，避免重复提交。') from None
        except Exception:
            raise MediaError('消息发送失败，请检查 OneBot/NapCat 连接和接收状态。') from None
        if not isinstance(reply, dict) or reply.get('status') == 'failed' or reply.get('retcode') not in (None, 0):
            raise MediaError('NapCat 未确认消息发送成功。')
        receipt = reply.get('data', reply)
        if not isinstance(receipt, dict) or not receipt.get('message_id'):
            raise MediaError('NapCat 未返回消息回执；为避免重复发送，本次不重试。')
        return receipt

    async def text_with_receipt(self, message: str):
        return await self._confirmed_segments([{'type': 'text', 'data': {'text': message}}])

    async def forward_text(self, chunks: list[str]):
        if not 1 <= len(chunks) <= 50 or any(not chunk or len(chunk) > 1500 for chunk in chunks):
            raise MediaError('正文不符合单条合并转发限制。')
        rows = [{'type': 'node', 'data': {'name': 'RConsole', 'uin': str(self.event.get_sender_id()),
            'content': [{'type': 'text', 'data': {'text': chunk}}]}} for chunk in chunks]
        return await self._confirmed_segments(rows, forward=True)

    async def file(self, path: Path, kind: str):
        if is_official(self.event):
            async with asyncio.timeout(self.timeout):
                return await send_file(self.event, path, kind)
        if self.event.get_platform_name() != 'aiocqhttp' or not hasattr(self.event, 'bot'):
            raise MediaError('媒体发送目前仅支持 OneBot11/NapCat。')
        encoded = await asyncio.to_thread(lambda: base64.b64encode(path.read_bytes()).decode('ascii'))
        payload = [{'type': kind, 'data': {'file': 'base64://' + encoded}}]
        group = self.event.get_group_id()
        params = {'group_id': int(group)} if group else {'user_id': int(self.event.get_sender_id())}
        self_id = getattr(self.event.message_obj, 'self_id', None)
        if self_id:
            params['self_id'] = self_id
        try:
            async with asyncio.timeout(self.timeout):
                response = await self.event.bot.call_action('send_group_msg' if group else 'send_private_msg',
                                                           message=payload, **params)
            if isinstance(response, dict) and (response.get('status') == 'failed' or response.get('retcode', 0) != 0):
                raise MediaError('NapCat 未接受媒体消息，请检查 QQ 风控和 OneBot 日志。')
        except TimeoutError:
            raise MediaError('媒体发送等待超时；请检查 NapCat 是否已收到，避免重复提交。') from None
        except MediaError:
            raise
        except Exception:
            raise MediaError('媒体发送失败，请检查 NapCat 连接、QQ 风控或调低文件大小上限。') from None
