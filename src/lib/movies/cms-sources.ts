/**
 * 影视采集源清单（第三方公开 CMS 接口，苹果 CMS 风格）。
 *
 * 统一用法：`<endpoint>?ac=detail&wd=<关键词>`，返回 JSON
 * `{ list: [{ vod_name, vod_year, vod_pic, vod_content, vod_class, vod_play_url }] }`。
 *
 * 这些站点域名更换频繁（同一家经常换 .com / .cc / 镜像站），某个源长期失败时
 * 直接替换/删除对应条目即可，不需要改调用方逻辑。
 * 顺序无意义：搜索是并发打的，单个源失败只影响该源的候选数量。
 */
export interface CmsSource {
  /** 源站名称，写进线路名（"线路 1 · 非凡资源"） */
  name: string;
  /** 接口基址，不带查询串 */
  endpoint: string;
}

export const CMS_SOURCES: readonly CmsSource[] = [
  { name: '量子资源', endpoint: 'https://cj.lziapi.com/api.php/provide/vod/' },
  { name: '非凡资源', endpoint: 'http://cj.ffzyapi.com/api.php/provide/vod/' },
  {
    name: '魔都资源',
    endpoint: 'https://www.mdzyapi.com/api.php/provide/vod/',
  },
  { name: '如意资源', endpoint: 'https://cj.rycjapi.com/api.php/provide/vod/' },
  { name: '极速资源', endpoint: 'https://jszyapi.com/api.php/provide/vod/' },
  { name: '金鹰资源', endpoint: 'https://jyzyapi.com/api.php/provide/vod/' },
  {
    name: '红牛资源',
    endpoint: 'https://www.hongniuzy2.com/api.php/provide/vod/',
  },
  {
    name: '光速资源',
    endpoint: 'https://api.guangsuapi.com/api.php/provide/vod/',
  },
  { name: '优质资源', endpoint: 'https://api.yzzy-api.com/inc/apijson.php' },
  {
    name: '虎牙资源',
    endpoint: 'https://www.huyaapi.com/api.php/provide/vod/',
  },
  {
    name: '百度资源',
    endpoint: 'https://api.apibdzy.com/api.php/provide/vod/',
  },
  { name: '暴风资源', endpoint: 'https://bfzyapi.com/api.php/provide/vod/' },
  {
    name: '无尽资源',
    endpoint: 'https://api.wujinapi.com/api.php/provide/vod/',
  },
  {
    name: '最大资源',
    endpoint: 'https://api.zuidapi.com/api.php/provide/vod/',
  },
  {
    name: '茅台资源',
    endpoint: 'https://caiji.maotaizy.cc/api.php/provide/vod/',
  },
  { name: '360资源', endpoint: 'https://www.360zy.com/api.php/provide/vod/' },
  { name: '1080资源', endpoint: 'https://api.1080zyku.com/inc/apijson.php' },
];
