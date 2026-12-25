export const benchmarkPreviewLimit = 128 * 1024;

export function benchmarkArtifactPreview(mediaType: string, sizeBytes: number): 'html' | 'text' | undefined {
  if (sizeBytes > benchmarkPreviewLimit) return;
  const type = mediaType.split(';', 1)[0].trim().toLowerCase();
  if (type === 'text/html') return 'html';
  if (/^(text\/(plain|markdown|csv)|application\/(json|x-ndjson))$/.test(type)) return 'text';
}

const reportElements = new Set(
  ('a abbr article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure ' +
    'footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span ' +
    'strong style sub summary sup table tbody td tfoot th thead time tr u ul var wbr').split(' '),
);
const reportAttributes = /^(?:aria-[\w-]+|data-[\w-]+|id|class|style|dir|lang|role|title|alt|width|height|colspan|rowspan|span|scope|start|reversed|align|valign|open)$/;
const embeddedImage = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";

export function benchmarkHtmlPreview(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;

  for (const element of template.content.querySelectorAll('*')) {
    if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !reportElements.has(element.localName)) {
      element.remove();
      continue;
    }
    for (const { name, value } of [...element.attributes]) {
      const safeImage = element.localName === 'img' && name === 'src' && embeddedImage.test(value);
      if (!safeImage && !reportAttributes.test(name)) element.removeAttribute(name);
    }
  }

  return {
    sandbox: '',
    referrerPolicy: 'no-referrer' as const,
    srcDoc: '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + csp +
      '"></head><body>' + template.innerHTML + '</body></html>',
  };
}
