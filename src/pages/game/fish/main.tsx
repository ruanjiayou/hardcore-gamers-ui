import React from 'react';
import { mountEntry } from '../../../bootstrap/entry';
import { gameUrl } from '../../../navigation';
import FishApp from './App';

// 首版是纯前端单机（AI 鱼），不注册 gameManager 的 socket 游戏模块
mountEntry(<FishApp />, gameUrl('fish'), { showNavbar: false });
