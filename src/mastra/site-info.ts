// 本站站点知识库：作为"本站导游"注入 Agent instructions。
// 来源：src/config/common.ts 的功能/路由清单 + public/language/header/locale.json(cn) 功能描述 + home 定位文案。
// 维护：新增/调整本站对外功能时，同步更新 features/extras 数组即可（纯静态、无运行时依赖）。

import { ProjectName, siteConfig, UpperCamelCaseName } from '@/config';

interface SiteFeature {
  name: string;
  route: string;
  summary: string;
}

interface SiteInfo {
  name: string;
  url: string;
  position: string;
  features: SiteFeature[];
  extras: string[];
}

// 对外功能清单（排除纯后台管理路由，如 音乐管理/用户管理/上传文件/访问日志等）
const siteInfo: SiteInfo = {
  name: siteConfig.name,
  url: siteConfig.url,
  position: `${UpperCamelCaseName}的个人网站。主要内容是分享照片，尤其是和朋友在 VRChat 里拍的照片；
    次要内容是编程笔记与技术分享；此外还集成了一批即开即用的小工具。
    源代码开源在 GitHub（github.com/Mahiro-Fox/${ProjectName}）。`,
  features: [
    { name: '关于我', route: '/about', summary: '站长的个人介绍。' },
    {
      name: '音频工具',
      route: '/audio',
      summary: '全部在浏览器本地运行的音频处理工具集合。',
    },
    {
      name: 'NCM 音乐解锁',
      route: '/audio/ncm',
      summary:
        '在浏览器本地将网易云 NCM 文件解密为原始 MP3 / FLAC，并写入标签与封面，不上传数据。',
    },
    {
      name: 'B站解析',
      route: '/bilibili-parse',
      summary: '解析 B 站视频链接。',
    },
    {
      name: 'AI 聊天',
      route: '/chat',
      summary: '与 AI 模型聊天（你正用于回答的页面）。',
    },
    {
      name: '互动体验',
      route: '/experience',
      summary:
        '基于 Three.js 的互动体验，包含照片长廊、Sonic 播放器、极光和 VRChat 头像预览。',
    },
    {
      name: '照片长廊',
      route: '/experience/passage',
      summary: '在 3D 照片隧道中穿行，浏览站内图库照片。',
    },
    {
      name: '极光',
      route: '/experience/aurora',
      summary: '光线步进渲染的极光夜空，支持拖拽视角与参数调节。',
    },
    {
      name: 'Sonic播放器',
      route: '/experience/sonic',
      summary:
        '3D 音频可视化音乐播放器，支持网易云与 QQ 云音乐搜索、播放与歌单。',
    },
    {
      name: 'VRChat 头像在线预览',
      route: '/experience/model',
      summary:
        '在电脑浏览器里预览 3D 头像，用功能轮盘试穿服装、切换配件。可用手势盘观察表情和动作联动，具体选项因模型而异。按 Alt+D 打开 Unity Animator 调试面板，也可拖入配套的 bundle.json 和 .vrm 文件。',
    },
    {
      name: 'Spine 动态壁纸',
      route: '/experience/wallpaper',
      summary: '选择喜欢的角色，全屏查看互动壁纸。',
    },
    { name: '留言墙', route: '/guestbook', summary: '访客留言与互动。' },
    {
      name: '图片转换压缩',
      route: '/image/compressor',
      summary: '在线图片压缩与格式转换工具。',
    },
    {
      name: '图片混淆',
      route: '/image/obfuscator',
      summary:
        '在浏览器内用密码驱动空间填充曲线置换混淆与还原图片，不上传数据。',
    },
    { name: 'MIDI', route: '/midi', summary: 'VRChat 中文吧自动钢琴工具。' },
    {
      name: '碎碎念',
      route: '/moments',
      summary: `${UpperCamelCaseName} 的日常动态，支持文字、图片、心情与位置。`,
    },
    {
      name: '影视收藏',
      route: '/movies',
      summary: '私人影视收藏库，含海报、标签、简介与播放链接。',
    },
    { name: '照片', route: '/photos', summary: '瀑布流形式的图片展示。' },
    {
      name: '视频',
      route: '/video',
      summary: `${UpperCamelCaseName} 的 VRChat 游玩录像`,
    },
    {
      name: '帖子（博客）',
      route: '/page/blog/1',
      summary: `浏览 ${UpperCamelCaseName} 写的博客文章，支持 mdx/md。`,
    },
    { name: '相册', route: '/page/gallery/1', summary: '浏览图片相册。' },
    {
      name: '秘密页面',
      route: '/secret',
      summary: '仅特定登录用户可访问的内容。',
    },
    { name: '设置', route: '/settings', summary: '个人设置与隐私。' },
    { name: '标签', route: '/tag', summary: '查看全站内容标签分类。' },
  ],
  extras: [
    '全站有全局音乐播放器，可在大多数页面播放站内歌曲（无独立栏目页），除了 /experience 以及其子页面。',
    '访客可在留言墙留言；遇到网站问题可在问题反馈里提交。',
    '设置页可在登录后访问，用于修改个人设置与隐私。',
    '有许多小工具可以试试，还有用 Three.js 构建的沉浸式场景。',
    'AI 聊天页含"标准对话"与"Agent 模式"，Agent 模式的回答即由你（当前 AI）完成，需要前台登录。',
  ],
};

// 生成"本站导游"背景指令，供 Agent 注入（纯字符串拼接，函数式）
const buildSiteGuideInstruction = (): string => `
【本站导游·背景知识】（当用户询问本网站是做什么的、有哪些功能时，依据以下信息用中文作答，无需调用工具）
本站名称：${siteInfo.name}（${siteInfo.url}）
定位：${siteInfo.position}
对外功能：
${siteInfo.features.map((f) => `- ${f.name}（入口 ${f.route}）：${f.summary}`).join('\n')}
补充：${siteInfo.extras.map((s) => `- ${s}`).join('\n')}
回答本站相关提问时直接引用以上信息；若用户想了解实时的内容数量等数据，可指出对应入口并建议其自行查看。`;

export { buildSiteGuideInstruction };
