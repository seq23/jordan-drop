// Where to find things to sell. Each link opens that site's own search. Nothing is copied from them.
const q = (s) => encodeURIComponent(String(s || '').trim());

export const SUPPLIERS = [
  { name: 'Amazon', use: 'Check what people pay now. Buy one to try.', home: 'https://www.amazon.com', search: (s) => `https://www.amazon.com/s?k=${q(s)}` },
  { name: 'Amazon Business', use: 'Buy many at once for less.', home: 'https://www.amazon.com/business', search: (s) => `https://www.amazon.com/s?k=${q(s)}+bulk` },
  { name: 'CJ Dropshipping', use: 'They ship to your buyer. Pick the US warehouse.', home: 'https://cjdropshipping.com', search: (s) => `https://cjdropshipping.com/search/${q(s)}.html` },
  { name: 'Zendrop', use: 'They ship to your buyer. Has US items.', home: 'https://zendrop.com', search: () => 'https://zendrop.com' },
  { name: 'Spocket', use: 'US and Europe sellers that ship for you.', home: 'https://www.spocket.co', search: () => 'https://www.spocket.co' },
  { name: 'AliExpress', use: 'Cheap but slow. Use it to see ideas.', home: 'https://www.aliexpress.com', search: (s) => `https://www.aliexpress.com/w/wholesale-${q(s).replace(/%20/g, '-')}.html` },
  { name: 'Faire', use: 'Small US brands, sold in small packs.', home: 'https://www.faire.com', search: (s) => `https://www.faire.com/search?q=${q(s)}` },
  { name: 'Alibaba', use: 'Large orders from factories. For later.', home: 'https://www.alibaba.com', search: (s) => `https://www.alibaba.com/trade/search?SearchText=${q(s)}` },
  { name: 'US warehouse picks', use: 'Find items that are already in the US.', home: 'https://cjdropshipping.com', search: (s) => `https://www.google.com/search?q=${q(`${s || ''} US warehouse dropshipping`)}` },
];
