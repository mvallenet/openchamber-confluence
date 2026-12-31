export type Space = { key: string; name: string };
export type Ref = { id: string; title: string };
export type Favorite = Space | Ref;
export const favoriteId = (item: Favorite) => 'key' in item ? `space:${item.key}` : `page:${item.id}`;
export type Batch<T> = { items: T[]; next: number | null };
export type Connection = {
  id: string; site: string; account: string; recent: Ref[]; favorites: Record<string, Favorite>; alwaysAsk: boolean;
};
export type Page = Ref & {
  snapshot: string; space: Space; ancestors: Ref[]; version: number; url: string; html: string;
};
export type Context = { directory: string; sessionId: string };
export type Target = { kind: 'child' } | { kind: 'section' | 'selection'; block: number; text: string };
export type Proposal = { requestId: string; storage: string; title?: string };
export type Review = {
  reviewId: string; page: Page; create: boolean; title: string;
  before: string; after: string; preview: string;
};
export const MAX_INPUT = 850_000;
export const MAX_REPLY = 200_000;
export const MAX_INSERT = 16_000;
