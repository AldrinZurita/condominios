// Carga los datos de la demo SOLO si aún no existen (a diferencia de importar-demo, que los reemplaza).
// Se usa en el arranque del despliegue: SEMBRAR_DEMO=0 lo desactiva (cuando ya haya condominios reales).
import { crearPool } from './conexion.ts';
import { importarDemo, generarRegistrosDemo } from './importar-demo.ts';

if (process.env.SEMBRAR_DEMO === '0') {
  console.log('sembrar-demo: desactivado (SEMBRAR_DEMO=0)');
} else {
  const pool = crearPool(undefined, 2);
  const { rows } = await pool.query("SELECT 1 FROM condominios WHERE slug = 'condominio-demo'");
  if (rows.length) console.log('sembrar-demo: la demo ya existe, no se toca');
  else { await importarDemo(pool, generarRegistrosDemo()); console.log('sembrar-demo: demo cargada'); }
  // Para probar con un número real de Meta (p. ej. el de prueba): se enlaza el condominio de demo a ese phone_number_id.
  const pid = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (pid) {
    const r = await pool.query(`UPDATE whatsapp_numeros SET phone_number_id = $1 WHERE condominio_id = (SELECT id FROM condominios WHERE slug = 'condominio-demo')`, [pid]);
    console.log(`sembrar-demo: demo enlazada al número de WhatsApp ${pid} (${r.rowCount} fila)`);
  }
  await pool.end();
}
