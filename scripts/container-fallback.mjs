/**
 * Plugin de PostCSS: los navegadores de celulares antiguos ignoran `@container`.
 * Por cada `@container app-content (…)` se agrega la misma regla como `@media`,
 * que solo se activa donde no hay consultas de contenedor. En el celular el
 * contenedor `app-content` ocupa todo el ancho, así que el resultado es igual.
 */
export const containerFallback = () => ({
  postcssPlugin: 'container-fallback',
  OnceExit(root, { AtRule }) {
    root.walkAtRules('container', rule => {
      const query = /^app-content\s+(\(.+\))$/s.exec(rule.params.trim())?.[1];
      if (!query) return;
      const media = new AtRule({ name: 'media', params: query });
      media.append(rule.nodes.map(node => node.clone()));
      const supports = new AtRule({ name: 'supports', params: 'not (container-type: inline-size)' });
      supports.append(media);
      rule.after(supports);
    });
  },
});
containerFallback.postcss = true;
