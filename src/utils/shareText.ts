/** Comparte un texto con la hoja nativa si existe; si no, lo copia al portapapeles. */
export async function shareText(title: string, text: string): Promise<'shared' | 'copied' | 'failed'> {
  const nav = globalThis.navigator as Navigator | undefined;
  try {
    if (nav?.share) {
      await nav.share({ title, text });
      return 'shared';
    }
  } catch (cause) {
    // Cerrar la hoja de compartir no es un error.
    if ((cause as { name?: string })?.name === 'AbortError') return 'failed';
  }
  try {
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return 'copied';
    }
  } catch { /* sigue al aviso de que no se pudo */ }
  return 'failed';
}
