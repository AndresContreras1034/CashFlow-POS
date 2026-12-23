#!/usr/bin/env python3
"""Convierte TOMAPEDIDOS_PRODUCTOS.xlsx a la plantilla de importación de CashFlow.

Uso (desde cualquier carpeta; requiere `pip install openpyxl`):

    python scripts/convertir-tomapedidos.py
    python scripts/convertir-tomapedidos.py ENTRADA.xlsx SALIDA.xlsx --decimales truncar

NO escribe en la base de datos. Genera un Excel con las 12 columnas que
espera la importación de la app y un reporte de ajustes. Para cargarlo:
Inventario -> Importar -> elegir el archivo generado -> revisar la VISTA
PREVIA (muestra errores y omitidas) -> confirmar.

Reglas de conversión (todas visibles en el reporte):
  - Producto  = NOMBRE sin espacios dobles ni sobrantes.
  - SKU       = CÓDIGO como texto (se conservan ceros a la izquierda, "0325").
  - Precio    = PRECIO BASE.   Costo = PRECIO DE COMPRA DEL PRODUCTO.
  - Stock     = CANTIDAD EN INVENTARIO. La app guarda stock ENTERO:
        negativo -> 0 (y se lista en el reporte);
        decimal  -> según --decimales (truncar por defecto: no infla el stock;
                    "13,5" cajas queda en 13; la fracción queda en el reporte).
  - Stock mínimo = PUNTO DE REORDEN.
  - Permitir stock negativo = Sí si VALIDAR EN INVENTARIO es 0 (vende sin stock), No si es 1.
  - IVA: la app no usa IVA; esas columnas se ignoran.
  - Categoría: el archivo trae solo códigos (1 a 5, sin nombre). Se traducen con
    CATEGORIAS (abajo) o con --categorias archivo.json. REVISA esos nombres.
"""

import argparse
import collections
import json
import math
import re
import sys
import unicodedata
import warnings
from pathlib import Path

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit("Falta openpyxl: ejecuta  pip install openpyxl")

warnings.filterwarnings("ignore")

# Nombres supuestos por el contenido de cada grupo: CONFIRMA o cámbialos.
CATEGORIAS = {
    "1": "Salsas",
    "2": "Cuidado personal y varios",
    "3": "Dulces",
    "4": "Galletas",
    "5": "Farmacia",
    "": "Sin categoría",
}

IMPORT_HEADERS = [
    "Producto", "Marca", "Categoría", "Descripción", "SKU", "Código de barras",
    "Precio", "Costo", "Stock", "Stock mínimo", "Atributos",
    "Permitir stock negativo",
]

# Posiciones en el archivo de Tomapedidos (fila de encabezados, base 0).
C_CODIGO, C_NOMBRE, C_CATEGORIA, C_PRECIO = 0, 1, 2, 5
C_STOCK, C_REORDEN, C_VALIDAR, C_ACTIVO, C_COSTO = 13, 14, 15, 19, 20


def limpiar_nombre(valor):
    return re.sub(r"\s+", " ", str(valor or "")).strip()


def clave(valor):
    t = unicodedata.normalize("NFD", valor.lower())
    return "".join(c for c in t if unicodedata.category(c) != "Mn")


def numero(valor, defecto=0.0):
    if valor in (None, ""):
        return defecto
    try:
        return float(str(valor).replace(",", "."))
    except ValueError:
        return defecto


def entero_pesos(valor):
    """Redondea a pesos enteros (mitad hacia arriba)."""
    from decimal import Decimal, ROUND_HALF_UP
    return int(Decimal(str(valor)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def entero_stock(valor, modo):
    """Devuelve (stock_entero, nota|None)."""
    if valor < 0:
        return 0, f"stock negativo ({valor:g}) puesto en 0"
    if float(valor).is_integer():
        return int(valor), None
    if modo == "redondear":
        r = int(math.floor(valor + 0.5))
        return r, f"stock decimal ({valor:g}) redondeado a {r}"
    if modo == "omitir":
        return 0, f"stock decimal ({valor:g}) puesto en 0"
    t = int(math.floor(valor))
    return t, f"stock decimal ({valor:g}) truncado a {t}"


def main():
    descargas = Path.home() / "Downloads"
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("entrada", nargs="?", default=str(descargas / "TOMAPEDIDOS_PRODUCTOS.xlsx"))
    ap.add_argument("salida", nargs="?", default=str(descargas / "PRODUCTOS_PARA_IMPORTAR.xlsx"))
    ap.add_argument("--decimales", choices=["truncar", "redondear", "omitir"], default="truncar")
    ap.add_argument("--categorias", help="JSON {\"2\": \"Nombre\", ...} que reemplaza los nombres por defecto")
    ap.add_argument("--incluir-inactivos", action="store_true", help="importa también los productos con ACTIVO = 0")
    args = ap.parse_args()

    categorias = dict(CATEGORIAS)
    if args.categorias:
        categorias.update(json.loads(Path(args.categorias).read_text(encoding="utf-8")))

    entrada = Path(args.entrada)
    if not entrada.exists():
        sys.exit(f"No existe el archivo: {entrada}")
    hoja = openpyxl.load_workbook(entrada, data_only=True).active

    salida_filas, notas, avisos = [], [], []
    vistos_nombre, vistos_sku = {}, set()
    omitidos = 0

    for n, fila in enumerate(hoja.iter_rows(min_row=2, values_only=True), start=2):
        if not fila or fila[C_CODIGO] in (None, ""):
            continue
        codigo = str(fila[C_CODIGO]).strip()
        nombre = limpiar_nombre(fila[C_NOMBRE])
        if not nombre:
            avisos.append(f"fila {n} (código {codigo}): sin nombre, omitida")
            omitidos += 1
            continue
        if str(fila[C_ACTIVO]).strip() == "0" and not args.incluir_inactivos:
            avisos.append(f"fila {n} ({nombre}): inactivo en el origen, omitido")
            omitidos += 1
            continue
        if clave(nombre) in vistos_nombre:
            avisos.append(f"fila {n} ({nombre}): nombre repetido tras limpiar espacios (ya está en la fila {vistos_nombre[clave(nombre)]}), omitida")
            omitidos += 1
            continue
        if codigo in vistos_sku:
            avisos.append(f"fila {n} ({nombre}): código {codigo} repetido, omitida")
            omitidos += 1
            continue
        vistos_nombre[clave(nombre)] = n
        vistos_sku.add(codigo)

        cat_codigo = str(fila[C_CATEGORIA] or "").strip()
        categoria = categorias.get(cat_codigo) or f"Categoría {cat_codigo}"
        # La moneda del sistema (COP) no admite centavos: pesos enteros.
        precio_orig = numero(fila[C_PRECIO])
        costo_orig = numero(fila[C_COSTO])
        precio = entero_pesos(precio_orig)
        costo = entero_pesos(costo_orig)
        if precio != precio_orig or costo != costo_orig:
            notas.append(f"{nombre} ({codigo}): pesos redondeados (precio {precio_orig:g}->{precio}, costo {costo_orig:g}->{costo})")
        stock, nota = entero_stock(numero(fila[C_STOCK]), args.decimales)
        if nota:
            notas.append(f"{nombre} ({codigo}): {nota}")
        if costo and precio and costo > precio:
            avisos.append(f"{nombre} ({codigo}): costo {costo:g} MAYOR que el precio {precio:g} (se importa igual)")
        if not costo:
            avisos.append(f"{nombre} ({codigo}): sin costo (queda en 0)")
        minimo = max(0, int(numero(fila[C_REORDEN])))
        # VALIDAR EN INVENTARIO = 0 en el origen: se vende aunque no haya stock.
        permitir_negativo = "No" if str(fila[C_VALIDAR]).strip() == "1" else "Sí"
        # El inventario del celular solo incluye productos con código de barras:
        # se usa el código del origen también como código de barras.
        salida_filas.append([nombre, "", categoria, "", codigo, codigo, precio, costo, stock, minimo, "", permitir_negativo])

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "PRODUCTOS"
    ws.append(IMPORT_HEADERS)
    for fila in salida_filas:
        ws.append(fila)
        celda = ws.cell(row=ws.max_row, column=5)  # SKU siempre como texto
        celda.number_format = "@"
        celda.value = fila[4]
    for col, ancho in zip("ABCDEFGHIJKL", (38, 10, 26, 14, 10, 16, 12, 12, 8, 13, 12, 22)):
        ws.column_dimensions[col].width = ancho
    wb.save(args.salida)

    cuenta = collections.Counter(f[2] for f in salida_filas)
    reporte = Path(args.salida).with_suffix(".reporte.txt")
    lineas = [
        f"Origen : {entrada}",
        f"Salida : {args.salida}",
        f"Productos convertidos: {len(salida_filas)}   Omitidos: {omitidos}",
        f"Decimales de stock: {args.decimales}",
        "",
        "Categorías (confirma los nombres; cámbialos con --categorias o editando CATEGORIAS):",
        *[f"  {k}: {v} productos" for k, v in sorted(cuenta.items())],
        "",
        f"AJUSTES DE STOCK ({len(notas)}):",
        *[f"  - {x}" for x in notas],
        "",
        f"AVISOS ({len(avisos)}):",
        *[f"  - {x}" for x in avisos],
    ]
    reporte.write_text("\n".join(lineas) + "\n", encoding="utf-8")

    print(f"Listo: {len(salida_filas)} productos -> {args.salida}")
    print(f"Reporte: {reporte}")
    print(f"Ajustes de stock: {len(notas)}  Avisos: {len(avisos)}  Omitidos: {omitidos}")


if __name__ == "__main__":
    main()
