export function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as { code?: string; message?: string };
  return (
    candidate.code === 'SQLITE_CONSTRAINT' ||
    candidate.message?.includes('UNIQUE constraint failed') === true
  );
}
