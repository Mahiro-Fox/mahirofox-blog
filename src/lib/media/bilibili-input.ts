/** 分享标题可能也含 BV 号，优先采用链接里的视频编号。 */
export function normalizeBilibiliInput(input: string): string | null {
  const text = input.trim();
  const link = text.match(
    /(?:https?:\/\/|^|[^\w./-])((?:b23\.tv|(?:(?:www|m|live)\.)?bilibili\.com)\/[^\s#]+)/i
  )?.[1];
  const source = link ?? text;
  const page = source.match(/[?&]p=(-?\d+)/)?.[1];
  const query = page ? '?p=' + page : '';
  const short = link?.match(/^b23\.tv\/([\w-]{1,64})\/?(?=$|[?，。！）】])/i);
  if (short) return 'https://b23.tv/' + short[1] + query;
  const room = link?.match(/^live\.bilibili\.com\/(?:blanc\/)?(\d+)/i);
  if (room) return 'https://live.bilibili.com/' + room[1];
  const bv = source.match(/BV[a-zA-Z0-9]{10}(?![a-zA-Z0-9])/)?.[0];
  return bv ? 'https://www.bilibili.com/video/' + bv + '/' + query : null;
}
