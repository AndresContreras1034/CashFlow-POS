"""Convierte un manual en Markdown a PDF con formato APA 7.

Uso: python scripts/manual-pdf.py ENTRADA.md SALIDA.pdf

Admite: un `#` (título), `##`/`###`/`####`, párrafos, listas `-` y `1.`,
tablas (precedidas de `Tabla: título`), negrita, cursiva, código y enlaces.
"""

import datetime
import re
import sys
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm, inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Frame, ListFlowable, ListItem, PageBreak, PageTemplate,
    Paragraph, Spacer, Table, TableStyle,
)
from reportlab.platypus.tableofcontents import TableOfContents

FONTS = Path(r"C:\Windows\Fonts")
for name, file in [("TNR", "times.ttf"), ("TNR-B", "timesbd.ttf"),
                   ("TNR-I", "timesi.ttf"), ("TNR-BI", "timesbi.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("TNR", normal="TNR", bold="TNR-B",
                              italic="TNR-I", boldItalic="TNR-BI")

# APA 7: Times New Roman 12, doble espacio, márgenes de 2,54 cm.
BODY = ParagraphStyle("body", fontName="TNR", fontSize=12, leading=24,
                      firstLineIndent=1.27 * cm, alignment=TA_LEFT)
FLAT = ParagraphStyle("flat", parent=BODY, firstLineIndent=0)
CENTER = ParagraphStyle("center", parent=FLAT, alignment=TA_CENTER)
CELL = ParagraphStyle("cell", parent=FLAT, fontSize=11, leading=15)
H1 = ParagraphStyle("h1", parent=CENTER, fontName="TNR-B", keepWithNext=1)
H2 = ParagraphStyle("h2", parent=FLAT, fontName="TNR-B", keepWithNext=1)
H3 = ParagraphStyle("h3", parent=FLAT, fontName="TNR-BI", keepWithNext=1)
REFERENCE = ParagraphStyle("ref", parent=FLAT, leftIndent=1.27 * cm,
                           firstLineIndent=-1.27 * cm)

MONTHS = ("enero febrero marzo abril mayo junio julio agosto septiembre "
          "octubre noviembre diciembre").split()


def inline(text):
    # Signos de ancho completo que Times New Roman no tiene.
    text = escape(text.strip().replace("\uff0b", "+"))
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", r'<font face="Courier" size="10">\1</font>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    return re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", text)


class Manual(BaseDocTemplate):
    def __init__(self, path, title):
        super().__init__(str(path), pagesize=LETTER, title=title,
                         author="CashFlow POS", leftMargin=inch,
                         rightMargin=inch, topMargin=inch, bottomMargin=inch)
        frame = Frame(inch, inch, self.width, self.height, 0, 0, 0, 0)
        self.addPageTemplates(PageTemplate("page", [frame], onPage=self.number))

    def number(self, canvas, _doc):
        canvas.setFont("TNR", 12)
        canvas.drawRightString(LETTER[0] - inch, LETTER[1] - 0.6 * inch,
                               str(canvas.getPageNumber()))

    def afterFlowable(self, flowable):
        level = {"h1": 0, "h2": 1}.get(getattr(getattr(flowable, "style", None), "name", ""))
        if level is not None:
            key = f"s{self.seq.nextf('toc')}"
            self.canv.bookmarkPage(key)
            self.notify("TOCEntry", (level, flowable.getPlainText(), self.page, key))


def table(rows, width):
    columns = len(rows[0])
    # Ancho según el texto más largo de cada columna, con un mínimo legible.
    weights = [min(max(max(len(r[i]) for r in rows), 10), 60) for i in range(columns)]
    data = [[Paragraph(inline(f"**{c}**" if n == 0 else c), CELL) for c in row]
            for n, row in enumerate(rows)]
    result = Table(data, colWidths=[width * w / sum(weights) for w in weights],
                   repeatRows=1)
    # Las tablas APA solo llevan líneas horizontales.
    result.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 1, colors.black),
        ("LINEBELOW", (0, 0), (-1, 0), 0.5, colors.black),
        ("LINEBELOW", (0, -1), (-1, -1), 1, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    return result


def parse(lines, width):
    story, title, i, tables, caption = [], "Manual de usuario", 0, 0, None
    item = re.compile(r"^(\s*)([-*]|\d+\.)\s+(.*)$")
    special = re.compile(r"^(#{1,4}\s|\||Tabla:|\s*([-*]|\d+\.)\s|---|```)")
    while i < len(lines):
        line = lines[i].rstrip()
        if not line or line == "---" or line.startswith("```"):
            i += 1
        elif heading := re.match(r"^(#{1,4})\s+(.*)$", line):
            level, text = len(heading[1]), heading[2]
            if level == 1:
                title = text
            else:
                style = {2: H1, 3: H2, 4: H3}[level]
                story.append(Paragraph(inline(text), style))
            i += 1
        elif line.startswith("Tabla:"):
            caption = line[6:].strip()
            i += 1
        elif line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-+:?", c) for c in cells):
                    rows.append(cells)
                i += 1
            tables += 1
            story.append(Paragraph(f"<b>Tabla {tables}</b>", ParagraphStyle(
                "tn", parent=FLAT, keepWithNext=1)))
            story.append(Paragraph(f"<i>{inline(caption or 'Resumen')}</i>", ParagraphStyle(
                "tt", parent=FLAT, keepWithNext=1)))
            story.append(table(rows, width))
            story.append(Spacer(1, 12))
            caption = None
        elif first := item.match(line):
            ordered, items = first[2][0].isdigit(), []
            while i < len(lines):
                found = item.match(lines[i])
                if found and found[2][0].isdigit() == ordered:
                    items.append(found[3])
                elif items and lines[i].startswith("  ") and lines[i].strip():
                    items[-1] += " " + re.sub(r"^[-*]\s+", "", lines[i].strip())
                else:
                    break
                i += 1
            story.append(ListFlowable(
                [ListItem(Paragraph(inline(t), FLAT)) for t in items],
                bulletType="1" if ordered else "bullet",
                start=None if ordered else "•",
                bulletFontName="TNR", bulletFontSize=12,
                bulletFormat="%s." if ordered else None,
                leftIndent=1.27 * cm))
        else:
            quoted = line.startswith(">")
            text = [line.lstrip("> ")]
            i += 1
            while i < len(lines) and lines[i].strip() and not special.match(lines[i]):
                if quoted != lines[i].startswith(">"):
                    break
                text.append(lines[i].lstrip("> ").strip())
                i += 1
            style = ParagraphStyle("quote", parent=FLAT, leftIndent=1.27 * cm) if quoted else BODY
            story.append(Paragraph(inline(" ".join(text)), style))
    return title, story


def main(source, target):
    lines = Path(source).read_text(encoding="utf-8").splitlines()
    title, body = parse(lines, LETTER[0] - 2 * inch)
    today = datetime.date.today()
    date = f"{today.day} de {MONTHS[today.month - 1]} de {today.year}"

    toc = TableOfContents()
    toc.levelStyles = [ParagraphStyle("t1", parent=FLAT),
                       ParagraphStyle("t2", parent=FLAT, leftIndent=1.27 * cm)]
    cover = [Spacer(1, 2 * inch), Paragraph(f"<b>{inline(title)}</b>", CENTER),
             Spacer(1, 24), Paragraph("CashFlow POS", CENTER),
             Paragraph("Documentación para usuarios", CENTER),
             Paragraph(date, CENTER), PageBreak(),
             Paragraph("<b>Tabla de contenido</b>", CENTER), toc, PageBreak(),
             Paragraph(f"<b>{inline(title)}</b>", CENTER)]
    year = today.year
    references = [PageBreak(), Paragraph("Referencias", H1),
                  Paragraph(f"CashFlow POS. ({year}). <i>CashFlow POS</i> (versión en "
                            "desarrollo) [Software].", REFERENCE),
                  Paragraph("American Psychological Association. (2020). <i>Publication manual "
                            "of the American Psychological Association</i> (7.ª ed.). "
                            "https://doi.org/10.1037/0000165-000", REFERENCE)]
    Manual(target, title).multiBuild(cover + body + references)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
