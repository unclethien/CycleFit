/** Stable thread response shared by collection and individual route handlers. */
export function threadView(thread: {
  id: string;
  cycleId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: thread.id,
    cycleId: thread.cycleId,
    createdAt: thread.createdAt.toISOString(),
    updatedAt: thread.updatedAt.toISOString(),
  };
}
