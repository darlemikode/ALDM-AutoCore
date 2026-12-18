import os
from fastapi import Request
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base
from dotenv import load_dotenv

load_dotenv(os.getenv("ENV_FILE") or None, override=True)  # ENV_FILE=.env.azure para usar otro archivo
# override=True: si no, con --reload el valor viejo del .env queda pegado en
# el proceso supervisor y los cambios al .env no se aplican hasta cerrar toda
# la terminal (no solo guardar un archivo).

# Por defecto usa SQLite: un solo archivo (sistema_mecanico.db), sin instalar
# ni levantar ningún servidor de base de datos. Si más adelante quieres usar
# PostgreSQL (recomendado para producción con varios usuarios a la vez),
# solo cambia DATABASE_URL en tu .env — ver .env.example.
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./sistema_mecanico.db")

es_sqlite = DATABASE_URL.startswith("sqlite")

if es_sqlite:
    # SQLite necesita este flag para que FastAPI (que usa varios hilos) no
    # truene con "SQLite objects created in a thread...".
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
else:
    # pool_pre_ping evita errores por conexiones caducadas (Postgres/SQL Server).
    # Azure SQL Basic (5 DTU, 2 GB) admite pocas peticiones simultáneas: un pool chico y
    # conexiones recicladas cada 30 min evitan saturarla y las desconexiones del lado de Azure.
    engine = create_engine(
        DATABASE_URL,
        pool_pre_ping=True,
        # 10 conexiones se quedan abiertas: abrir una nueva contra Azure SQL tarda ~1 s, y el panel
        # pide ~10 cosas a la vez. Las de "overflow" se cierran al devolverse, por eso conviene que sean pocas.
        pool_size=int(os.getenv("DB_POOL_SIZE", "10")),
        max_overflow=int(os.getenv("DB_MAX_OVERFLOW", "5")),
        pool_recycle=1800,
        pool_timeout=30,
    )

from .rendimiento import instalar as _instalar_medicion  # noqa: E402

_instalar_medicion(engine)  # cuenta consultas y tiempo en la base por petición (panel Rendimiento)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db(request: Request = None):
    """Sesión acotada al taller de quien hace la petición (ver
    sesion_taller.py / tenancy.py)."""
    from .sesion_taller import preparar_sesion

    db = SessionLocal()
    try:
        preparar_sesion(db, request)
        yield db
    finally:
        db.close()


def get_db_global():
    """Sesión SIN filtro de taller — solo para la súper administración
    (sus endpoints además exigen es_superadmin)."""
    from .tenancy import MODO_SUPERADMIN, fijar_tenant

    db = SessionLocal()
    fijar_tenant(db, MODO_SUPERADMIN)
    try:
        yield db
    finally:
        db.close()


def sesion_global():
    """Para código fuera de una petición (arranque, tareas)."""
    from .tenancy import MODO_SUPERADMIN, fijar_tenant

    db = SessionLocal()
    fijar_tenant(db, MODO_SUPERADMIN)
    return db
