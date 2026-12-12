const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const DB_PATH = path.join(__dirname, 'autoshoe.db');

// Coordenadas físicas reales del pórtico cartesiano
const COORDENADAS = {
  A1: { col: 0, fila: 0, x_mm: 250,  y_mm: 1800, pasosY: 3600, pasosX: 500 },
  A2: { col: 1, fila: 0, x_mm: 750,  y_mm: 1800, pasosY: 3600, pasosX: 1500 },
  A3: { col: 2, fila: 0, x_mm: 1250, y_mm: 1800, pasosY: 3600, pasosX: 2500 },
  B1: { col: 0, fila: 1, x_mm: 250,  y_mm: 950,  pasosY: 1900, pasosX: 500 },
  B2: { col: 1, fila: 1, x_mm: 750,  y_mm: 950,  pasosY: 1900, pasosX: 1500 },
  B3: { col: 2, fila: 1, x_mm: 1250, y_mm: 950,  pasosY: 1900, pasosX: 2500 }
};

let db = null;

function guardarDB() {
  if (!db) return;
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function runSql(sql, params = [], persist = true) {
  db.run(sql, params);
  if (persist) guardarDB();
}

async function iniciarServidor() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`CREATE TABLE IF NOT EXISTS inventario (
    celda TEXT PRIMARY KEY,
    modelo TEXT,
    talla INTEGER,
    estado TEXT
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    evento TEXT,
    fecha DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  const iniciales = [
    ["A1", "Running Pro", 42, "OCUPADA"],
    ["A2", "Urban Classic", 40, "OCUPADA"],
    ["A3", "Disponible", 0, "LIBRE"],
    ["B1", "Sport Air", 41, "OCUPADA"],
    ["B2", "Disponible", 0, "LIBRE"],
    ["B3", "Trail X", 43, "OCUPADA"]
  ];

  for (const fila of iniciales) {
    db.run("INSERT OR IGNORE INTO inventario VALUES (?, ?, ?, ?)", fila);
  }
  guardarDB();

  app.use(express.static(path.join(__dirname, 'public')));

  let emergencia = false;

  io.on('connection', (socket) => {
    console.log('Cliente conectado al panel AutoShoe Logistics');

    try {
      const rows = queryAll("SELECT * FROM inventario");
      socket.emit('actualizar_inventario', rows);
    } catch (err) {
      console.error('Error leyendo inventario:', err);
    }

    socket.on('orden_transelevador', (data) => {
      if (emergencia) {
        socket.emit('estado_sistema', {
          estado: 'EMERGENCIA',
          celda: 'DETENIDO',
          fase: 'E-STOP BLOQUEADO',
          mensaje: 'Sistema detenido por emergencia. Presiona Rearmar para continuar.'
        });
        return;
      }

      const dest = COORDENADAS[data.celda] || { col: 0, fila: 0, x_mm: 250, y_mm: 950, pasosY: 1900, pasosX: 500 };
      runSql("INSERT INTO logs (evento) VALUES (?)", [`Orden: ${data.accion} en celda ${data.celda}`]);

      // FASE 1: Subida en Eje Y (Motores Y + A sincronizados)
      io.emit('estado_sistema', {
        estado: 'EN MARCHA',
        celda: data.celda,
        fase: '1. ELEVACIÓN EJE Y/A',
        robot: { col: -1, fila: dest.fila, x_mm: 0, y_mm: dest.y_mm, pasosY: dest.pasosY, pasosX: 0, pinza: false, cargando: data.accion === 'ALMACENAR', movY: true, movX: false },
        mensaje: `Subiendo puente vertical (Motores Y y A) hasta Y = ${dest.y_mm} mm (${dest.pasosY} pasos)...`
      });

      // FASE 2: Desplazamiento horizontal en Eje X
      setTimeout(() => {
        if (emergencia) return;
        io.emit('estado_sistema', {
          estado: 'EN MARCHA',
          celda: data.celda,
          fase: '2. TRASLACIÓN EJE X',
          robot: { col: dest.col, fila: dest.fila, x_mm: dest.x_mm, y_mm: dest.y_mm, pasosY: dest.pasosY, pasosX: dest.pasosX, pinza: false, cargando: data.accion === 'ALMACENAR', movY: false, movX: true },
          mensaje: `Desplazando carro Eje X hacia columna ${data.celda} (X = ${dest.x_mm} mm, ${dest.pasosX} pasos)...`
        });
      }, 1100);

      // FASE 3: Extensión de efector en celda (Toma o Depósito de caja)
      setTimeout(() => {
        if (emergencia) return;
        io.emit('estado_sistema', {
          estado: 'EN MARCHA',
          celda: data.celda,
          fase: `3. ${data.accion} CAJA`,
          robot: { col: dest.col, fila: dest.fila, x_mm: dest.x_mm, y_mm: dest.y_mm, pasosY: dest.pasosY, pasosX: dest.pasosX, pinza: true, cargando: true, movY: false, movX: false },
          mensaje: `${data.accion === 'EXTRAER' ? 'Extrayendo' : 'Depositando'} caja en celda ${data.celda}...`
        });
      }, 2200);

      // FASE 4: Retorno en Eje X al origen izquierdo
      setTimeout(() => {
        if (emergencia) return;
        io.emit('estado_sistema', {
          estado: 'EN MARCHA',
          celda: data.celda,
          fase: '4. RETORNO EJE X',
          robot: { col: -1, fila: dest.fila, x_mm: 0, y_mm: dest.y_mm, pasosY: dest.pasosY, pasosX: 0, pinza: false, cargando: data.accion === 'EXTRAER', movY: false, movX: true },
          mensaje: `Retornando carro Eje X a columna de descenso (X = 0 mm)...`
        });
      }, 3100);

      // FASE 5: Descenso Eje Y a HOME (0,0) y actualización de base de datos
      setTimeout(() => {
        if (emergencia) return;
        const nuevoEstado = data.accion === 'EXTRAER' ? 'LIBRE' : 'OCUPADA';
        const modelo = data.accion === 'EXTRAER' ? 'Disponible' : 'Caja Ingresada';
        const talla = data.accion === 'EXTRAER' ? 0 : 42;

        runSql(
          "UPDATE inventario SET estado = ?, modelo = ?, talla = ? WHERE celda = ?",
          [nuevoEstado, modelo, talla, data.celda]
        );

        try {
          const rows = queryAll("SELECT * FROM inventario");
          io.emit('actualizar_inventario', rows);
        } catch (err) {
          console.error('Error actualizando inventario:', err);
        }

        io.emit('estado_sistema', {
          estado: 'EN ESPERA',
          celda: 'HOME (0,0)',
          fase: 'REPOSO / LISTO',
          robot: { col: -1, fila: 2, x_mm: 0, y_mm: 0, pasosY: 0, pasosX: 0, pinza: false, cargando: false, movY: false, movX: false },
          mensaje: `Ciclo finalizado en ${data.celda}. Transelevador en HOME (X=0, Y=0).`
        });
      }, 4200);
    });

    socket.on('emergencia', () => {
      emergencia = true;
      runSql("INSERT INTO logs (evento) VALUES ('PARADA DE EMERGENCIA ACTIVADA')");
      io.emit('estado_sistema', {
        estado: 'EMERGENCIA',
        celda: 'DETENIDO',
        fase: 'E-STOP ACTIVO',
        estop: true,
        mensaje: '¡¡ PARADA DE EMERGENCIA ACTIVADA !! Drivers deshabilitados.'
      });
    });

    socket.on('rearmar', () => {
      emergencia = false;
      io.emit('estado_sistema', {
        estado: 'EN ESPERA',
        celda: 'HOME (0,0)',
        fase: 'REPOSO / LISTO',
        estop: false,
        robot: { col: -1, fila: 2, x_mm: 0, y_mm: 0, pasosY: 0, pasosX: 0, pinza: false, cargando: false, movY: false, movX: false },
        mensaje: 'Sistema rearmado en posición HOME (0,0).'
      });
    });
  });

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Servidor corriendo en puerto ${PORT}`);
  });
}

iniciarServidor().catch((err) => {
  console.error('Error al iniciar el servidor:', err);
  process.exit(1);
});