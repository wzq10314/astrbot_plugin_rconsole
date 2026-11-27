import types
import unittest
from unittest.mock import AsyncMock, patch

from test_plugin import RConsolePlugin  # initializes the existing AstrBot test stubs
from astrbot_plugin_rconsole.adapters.onebot import OneBotSender
from astrbot_plugin_rconsole.services.models import MediaError, MediaResult
from astrbot_plugin_rconsole.services.pipeline import send_result_summary


def delivery(*, group=None, platform='aiocqhttp', returns=None):
    bot = types.SimpleNamespace(call_action=AsyncMock(side_effect=returns or [{'message_id': 1}, {'message_id': 2}]))
    event = types.SimpleNamespace(bot=bot, get_group_id=lambda: group, get_platform_name=lambda: platform,
        get_sender_id=lambda: '2001', message_obj=types.SimpleNamespace(self_id='2002'),
        send=AsyncMock(), plain_result=lambda text: text)
    return OneBotSender(event), bot


class XiaohongshuForwardTests(unittest.IsolatedAsyncioTestCase):
    def note(self, description):
        return MediaResult('小红书', '笔记标题', '笔记作者', 'https://www.xiaohongshu.com/explore/fixture', description=description)

    async def test_short_stays_one_message(self):
        sender, bot = delivery()
        await send_result_summary('xiaohongshu', self.note('完整短文'), sender)
        self.assertIn('完整短文', sender.event.send.await_args.args[0])
        bot.call_action.assert_not_awaited()

    async def test_long_group_header_then_complete_body_in_one_forward(self):
        sender, bot = delivery(group='4321')
        text = '内容🧪' * 670
        await send_result_summary('xiaohongshu', self.note(text), sender)
        first, second = bot.call_action.await_args_list
        self.assertEqual(first.args, ('send_group_msg',))
        self.assertEqual(second.args, ('send_group_forward_msg',))
        self.assertEqual(first.kwargs['group_id'], 4321)
        self.assertEqual(second.kwargs['group_id'], 4321)
        self.assertNotIn('内容', first.kwargs['message'][0]['data']['text'])
        self.assertEqual(''.join(row['data']['content'][0]['data']['text'] for row in second.kwargs['messages']), text)

    async def test_unknown_receipt_aborts_and_never_retries(self):
        sender, bot = delivery(returns=[{}])
        with self.assertRaisesRegex(MediaError, '回执'):
            await send_result_summary('xiaohongshu', self.note('正文' * 50), sender)
        self.assertEqual(bot.call_action.await_count, 1)
        self.assertEqual(bot.call_action.await_args.args, ('send_private_msg',))

    async def test_official_reuses_confirmed_segments_without_onebot(self):
        sender, bot = delivery(platform='qq_official')
        with patch('astrbot_plugin_rconsole.adapters.onebot.send_segments', new_callable=AsyncMock) as official:
            await send_result_summary('xiaohongshu', self.note('正文' * 50), sender)
        self.assertEqual(official.await_count, 2)
        self.assertEqual(official.await_args_list[1].args[1][0]['type'], 'node')
        bot.call_action.assert_not_awaited()

    async def test_excess_content_is_not_truncated_or_sent(self):
        sender, bot = delivery()
        with self.assertRaisesRegex(MediaError, '超过'):
            await send_result_summary('xiaohongshu', self.note('文' * 75001), sender)
        bot.call_action.assert_not_awaited()
        sender.event.send.assert_not_awaited()
