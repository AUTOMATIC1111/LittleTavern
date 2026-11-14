function dataPath(id) {
  return `/api/extensions/${encodeURIComponent(id)}/data`;
}

async function responseData(response) {
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || response.statusText || 'Request failed');
  return data;
}

export async function readExtensionData(id) {
  const data = await responseData(await fetch(dataPath(id)));
  return data?.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : {};
}

export async function writeExtensionData(id, value) {
  const data = await responseData(await fetch(dataPath(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value)
  }));
  return data?.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : {};
}
