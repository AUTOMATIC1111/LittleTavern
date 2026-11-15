export function describeFetchError(error) {
  const cause = error?.cause;
  const code = cause?.code || error?.code;
  if (typeof code === 'string' && code) {
    const address = cause?.address
      ? `${cause.address}${cause.port ? `:${cause.port}` : ''}`
      : '';
    return address ? `${code} (${address})` : code;
  }

  return cause?.message || error?.message || 'unknown error';
}
