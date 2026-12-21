"""Genera docs/Manual-CashFlow-POS-celular.pdf (formato APA 7) desde docs/MANUAL-USUARIO.md.

Uso: pip install reportlab && python scripts/generar-manual.py
"""
import re
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, Frame, PageBreak, PageTemplate, Paragraph,
                                Spacer, Table, TableStyle, KeepTogether)
from reportlab.platypus.tableofcontents import TableOfContents

ROOT = Path(__file__).resolve().parent.parent
FONTS = Path('C:/Windows/Fonts')
for name, file in [('Times', 'times'), ('Times-B', 'timesbd'), ('Times-I', 'timesi'), ('Times-BI', 'timesbi')]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / f'{file}.ttf')))
pdfmetrics.registerFontFamily('Times', normal='Times', bold='Times-B', italic='Times-I', boldItalic='Times-BI')

body = ParagraphStyle('body', fontName='Times', fontSize=12, leading=24, firstLineIndent=0.5 * inch)
flat = ParagraphStyle('flat', parent=body, firstLineIndent=0)
item = ParagraphStyle('item', parent=flat, leftIndent=0.5 * inch, bulletIndent=0.25 * inch)
h1 = ParagraphStyle('h1', parent=flat, fontName='Times-B', alignment=TA_CENTER, keepWithNext=1)
h2 = ParagraphStyle('h2', parent=flat, fontName='Times-B', keepWithNext=1)
cell = ParagraphStyle('cell', parent=flat, fontSize=11, leading=14)
center = ParagraphStyle('center', parent=flat, alignment=TA_CENTER)


def inline(text):
    text = escape(text)
    text = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', text)
    text = re.sub(r'\*(.+?)\*', r'<i>\1</i>', text)
    return re.sub(r'`(.+?)`', r'\1', text)


class Manual(BaseDocTemplate):
    def afterFlowable(self, flowable):
        style = getattr(flowable, 'style', None)
        if style is h1 or style is h2:
            level = 0 if style is h1 else 1
            text = flowable.getPlainText()
            key = f'h{self.seq.nextf("toc")}'
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(text, key, level)
            self.notify('TOCEntry', (level, text, self.page, key))


def page_number(canvas, doc):
    canvas.setFont('Times', 12)
    canvas.drawRightString(letter[0] - inch, letter[1] - 0.6 * inch, str(doc.page))


def table(rows, number, title, before):
    data = [[Paragraph(inline(value), cell) for value in row] for row in rows]
    flow = Table(data, colWidths=[6.5 * inch / len(rows[0])] * len(rows[0]), repeatRows=1)
    flow.setStyle(TableStyle([
        ('LINEABOVE', (0, 0), (-1, 0), 0.8, colors.black), ('LINEBELOW', (0, 0), (-1, 0), 0.6, colors.black),
        ('LINEBELOW', (0, -1), (-1, -1), 0.8, colors.black), ('VALIGN', (0, 0), (-1, -1), 'TOP'),
    ]))
    head = [*before, Paragraph(f'<b>Tabla {number}</b>', flat), Paragraph(f'<i>{inline(title)}</i>', flat), flow, Spacer(1, 14)]
    return KeepTogether(head)


def parse(lines):
    story, i, tables, caption = [], 0, 0, ''
    while i < len(lines):
        line = lines[i].rstrip()
        if line.startswith('# '):
            pass
        elif line.startswith('## '):
            story.append(Paragraph(inline(line[3:]), h1))
        elif line.startswith('### '):
            story.append(Paragraph(inline(line[4:]), h2))
        elif line.startswith('Tabla:'):
            caption = line[6:].strip()
        elif line.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].startswith('|'):
                values = [v.strip() for v in lines[i].strip().strip('|').split('|')]
                if not all(set(v) <= set('-: ') for v in values):
                    rows.append(values)
                i += 1
            tables += 1
            # El título de la sección baja junto con su tabla.
            head = [story.pop()] if story and getattr(story[-1], 'style', None) in (h1, h2) else []
            story.append(table(rows, tables, caption, head))
            continue
        elif re.match(r'^(\d+)\. |^- ', line):
            number = re.match(r'^(\d+)\. ', line)
            text = line[number.end():] if number else line[2:]
            story.append(Paragraph(inline(text), item, bulletText=f'{number.group(1)}.' if number else '•'))
        elif line:
            story.append(Paragraph(inline(line), body))
        i += 1
    return story


source = (ROOT / 'docs' / 'MANUAL-USUARIO.md').read_text(encoding='utf-8').splitlines()
toc = TableOfContents()
toc.levelStyles = [ParagraphStyle('toc0', parent=flat, fontName='Times-B', leading=20),
                   ParagraphStyle('toc1', parent=flat, leftIndent=0.3 * inch, leading=18)]
story = [Spacer(1, 2 * inch), Paragraph('<b>Manual del vendedor de la aplicación móvil CashFlow POS</b>', center),
         Spacer(1, 24), Paragraph('CashFlow POS', center), Paragraph('Documentación para usuarios', center),
         Paragraph('20 de diciembre de 2026', center), PageBreak(),
         Paragraph('<b>Tabla de contenido</b>', center), toc, PageBreak()]
story += parse(source)
story += [PageBreak(), Paragraph('Referencias', h1)]
hanging = ParagraphStyle('ref', parent=flat, leftIndent=0.5 * inch, firstLineIndent=-0.5 * inch)
story += [Paragraph('American Psychological Association. (2020). <i>Publication manual of the American Psychological Association</i> (7.ª ed.). https://doi.org/10.1037/0000165-000', hanging),
          Paragraph('CashFlow POS. (2026). <i>CashFlow POS</i> (versión 0.1.0) [Software].', hanging)]

doc = Manual(str(ROOT / 'docs' / 'Manual-CashFlow-POS-celular.pdf'), pagesize=letter,
             leftMargin=inch, rightMargin=inch, topMargin=inch, bottomMargin=inch,
             title='Manual del vendedor de la aplicación móvil CashFlow POS', author='CashFlow POS')
frame = Frame(inch, inch, letter[0] - 2 * inch, letter[1] - 2 * inch, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
doc.addPageTemplates(PageTemplate(id='page', frames=frame, onPage=page_number))
doc.multiBuild(story)
print('Manual generado:', doc.page, 'páginas')
