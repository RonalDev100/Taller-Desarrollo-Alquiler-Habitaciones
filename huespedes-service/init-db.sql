IF NOT EXISTS (SELECT * FROM sys.databases WHERE name = 'db_huespedes')
BEGIN
    CREATE DATABASE [db_huespedes];
END
GO
