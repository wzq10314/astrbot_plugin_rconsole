"""Upstream 66d2081 scope, plus the retained AstrBot single dispatch contract."""
from pathlib import Path
import unittest
from unittest.mock import AsyncMock,patch
from test_plugin import Event,RConsolePlugin
from astrbot_plugin_rconsole.utils.config import load_config

class UpstreamPrivateTests(unittest.IsolatedAsyncioTestCase):
    async def call(self,config,event,engine=True):
        plugin=RConsolePlugin(None,{'media_cooldown':0,'engine_enable':engine,**config})
        with patch.object(plugin.engine,'execute',AsyncMock()) as core,patch('astrbot_plugin_rconsole.main.parse_and_send',AsyncMock()) as native:
            replies=[x async for x in plugin.on_media(event)]
            return core.await_count,native.await_count,replies

    async def test_private_default_off_for_core_and_native(self):
        for engine in (True,False):
            self.assertEqual(await self.call({},Event('https://v.douyin.com/test'),engine),(0,0,[]))

    async def test_private_optin_core_and_native_once(self):
        for engine in (True,False):
            expected=(1,0,[]) if engine else (0,1,[])
            self.assertEqual(await self.call({'upstream':{'privateResolve':True}},Event('https://v.douyin.com/test'),engine),expected)

    async def test_group_not_affected_by_private_switch(self):
        self.assertEqual(await self.call({},Event('https://v.douyin.com/test',private=False)),(1,0,[]))

    async def test_channel_never_treated_as_group(self):
        event=Event('https://v.douyin.com/test',private=False);event.get_group_id=lambda:''
        self.assertEqual(await self.call({'upstream':{'privateResolve':True}},event),(0,0,[]))

    async def test_admin_login_and_translation_not_disabled(self):
        for command in ('#rnq','翻英hello'):
            self.assertEqual(await self.call({},Event(command,admin=True)),(1,0,[]))

    async def test_same_native_message_not_double_dispatched(self):
        plugin=RConsolePlugin(None,{'media_cooldown':0,'engine_enable':False,'upstream':{'privateResolve':True}})
        event=Event('https://v.douyin.com/same')
        with patch('astrbot_plugin_rconsole.main.parse_and_send',AsyncMock()) as send:
            [x async for x in plugin.on_media(event)]
            [x async for x in plugin.on_media(event)]
            send.assert_awaited_once()

    def test_switch_is_strict_boolean(self):
        for value in ('false',1,None):
            with self.assertRaisesRegex(ValueError,'privateResolve'):load_config({'upstream':{'privateResolve':value}},Path('.'))
        self.assertEqual(load_config({},Path('.'))['upstream'],{})
