import { invoke } from '@tauri-apps/api/core';

/** Android: adjunta el PDF y abre el chat de WhatsApp del número (solo dígitos). */
export async function sharePdfToWhatsapp(fileName: string, pdf: Blob, phone: string, subject: string): Promise<void> {
  const content = Array.from(new Uint8Array(await pdf.arrayBuffer()));
  await invoke('share_pdf', { fileName, content, subject, phone });
}
