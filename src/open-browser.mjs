import { requireValue } from './errors.mjs';
import { webUrl } from './link-target.mjs';

export async function openBrowser(value, dispatch) {
    const url = webUrl(value);
    requireValue(url, 'Only HTTP and HTTPS links can open in the browser.');
    await dispatch(url.href);
}
