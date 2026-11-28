import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuth } from "@/lib/supabase/tenant-api";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { successResponse, errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { buildXlsxBuffer, xlsxResponseHeaders } from "@/lib/excel/export";
import { reporteVentas, esModalidad } from "@/lib/ventas/server/reporte-ventas-pg";

/** Acepta solo YYYY-MM-DD; cualquier otra cosa se ignora en vez de romper. */
function fecha(v: string | null): string | null {
  if (!v) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

/** Acepta solo HH:MM (00:00–23:59). */
function hora(v: string | null): string | null {
  if (!v) return null;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
}

/**
 * GET /api/reportes/ventas?desde=&hasta=&modalidad=&anuladas=1
 * Ventas del período con el corte por modalidad (salón, delivery, retiro…),
 * método de pago, día y producto.
 */
export async function GET(request: NextRequest) {
  try {
    const tenant = await getTenantSupabaseFromAuth(request);
    if (!tenant) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });
    const schema = await fetchDataSchemaForEmpresaId(tenant.auth.empresa_id);

    const sp = request.nextUrl.searchParams;
    const modalidadRaw = (sp.get("modalidad") ?? "").trim();

    const desde = fecha(sp.get("desde"));
    const hasta = fecha(sp.get("hasta"));
    const horaDesde = hora(sp.get("hora_desde"));
    const horaHasta = hora(sp.get("hora_hasta"));

    const data = await reporteVentas(schema, tenant.auth.empresa_id, {
      desde,
      hasta,
      horaDesde,
      horaHasta,
      modalidad: esModalidad(modalidadRaw) ? modalidadRaw : null,
      incluirAnuladas: sp.get("anuladas") === "1",
    });

    if (sp.get("formato") === "xlsx") {
      const filas = data.por_producto.map((p) => ({
        producto: p.producto,
        cantidad: p.cantidad,
        precio: p.cantidad > 0 ? Math.round(p.total / p.cantidad) : 0,
        total: Math.round(p.total),
      }));
      const totalGeneral = filas.reduce((a, x) => a + x.total, 0);
      const cantidadTotal = filas.reduce((a, x) => a + x.cantidad, 0);
      const periodo =
        `${desde ?? "inicio"}${horaDesde ? " " + horaDesde : ""} a ` +
        `${hasta ?? "hoy"}${horaHasta ? " " + horaHasta : ""}`;
      const todas = [
        ...filas,
        { producto: "TOTAL GENERAL", cantidad: cantidadTotal, precio: null as number | null, total: totalGeneral },
      ];
      const buf = buildXlsxBuffer(
        todas,
        [
          { header: "Producto", value: (r) => r.producto, width: 40 },
          { header: "Cantidad vendida", value: (r) => r.cantidad, width: 18 },
          { header: "Precio unitario", value: (r) => r.precio, width: 16 },
          { header: `Total vendido (${periodo})`, value: (r) => r.total, width: 34 },
        ],
        { sheetName: "Articulos vendidos" }
      );
      const nombre = `articulos_vendidos_${desde ?? "todo"}${horaDesde ? "_" + horaDesde.replace(":", "") : ""}_${hasta ?? "todo"}${horaHasta ? "_" + horaHasta.replace(":", "") : ""}`;
      return new NextResponse(new Uint8Array(buf), { status: 200, headers: xlsxResponseHeaders(nombre) });
    }

    return NextResponse.json(successResponse(data));
  } catch (err) {
    console.error("[/api/reportes/ventas]", err instanceof Error ? err.message : err);
    return NextResponse.json(errorResponse("No se pudo generar el reporte de ventas."), { status: 500 });
  }
}
