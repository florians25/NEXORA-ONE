-- Einmalig als Datenbank-Administrator ausführen, z. B.:
--   psql -v owner_password=... -v app_password=... -f infra/db-roles.sql
-- nexora_owner besitzt das Schema (Migrationen, Betreiber-Konsole).
-- nexora_app ist die Laufzeitrolle der API und unterliegt Row Level Security.
SELECT 'CREATE ROLE nexora_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_owner') \gexec
SELECT 'CREATE ROLE nexora_app' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') \gexec
ALTER ROLE nexora_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_password';
ALTER ROLE nexora_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'app_password';
SELECT 'CREATE DATABASE nexora OWNER nexora_owner' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'nexora') \gexec
REVOKE ALL ON DATABASE nexora FROM PUBLIC;
GRANT CONNECT ON DATABASE nexora TO nexora_app;
\connect nexora
ALTER SCHEMA public OWNER TO nexora_owner;
