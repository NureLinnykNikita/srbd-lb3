const express = require('express');
const sql = require('mssql');
const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');
const dotenv = require('dotenv');

dotenv.config();

const app = express();
const port = 3000;

app.use(express.json());

const dbConfig = {
    user: process.env.DB_USER,
    password: process.env.DB_PWD,
    server: 'localhost',
    database: process.env.DB_NAME,
    options: {
        encrypt: false,
        trustServerCertificate: true
    }
}

const swaggerOptions = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'Library API',
            version: '1.0.0',
            description: 'API для лабораторної роботи з БД на Node.js',
        },
        servers: [
            {
                url: 'http://localhost:3000',
            },
        ],
    },
    apis: ['./server.js'],
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

sql.connect(dbConfig).then(pool => {
    if (pool.connected) {
        console.log('Connected to SQL Server successfully!');
    }
    return pool;
}).catch(err => {
    console.error('Database connection failed: ', err);
});

/**
 * @swagger
 * components:
 *   schemas:
 *     BookReturn:
 *       type: object
 *       required:
 *         - borrowId
 *         - dateReturn
 *       properties:
 *         borrowId:
 *           type: integer
 *           description: ID позички
 *         dateReturn:
 *           type: string
 *           format: date
 *           description: Дата повернення (YYYY-MM-DD)
 *     ErrorTest:
 *       type: object
 *       properties:
 *         quantity:
 *           type: integer
 *           description: Кількість для оновлення (від'ємне значення викличе помилку)
 */


/**
 * @swagger
 * /api/books/{id}/details:
 *   get:
 *     summary: 1. Виведення інформації з пов'язаних таблиць
 *     description: Отримує детальну інформацію про книгу та історію її видач (borrowings).
 *     parameters:
 *       - in: path
 *         name: id
 *         schema:
 *           type: integer
 *         required: true
 *         description: ID книги
 *     responses:
 *       200:
 *         description: Успішна відповідь з даними
 *       404:
 *         description: Книгу не знайдено
 *       500:
 *         description: Помилка сервера
 */
app.get('/api/books/:id/details', async (req, res) => {
    try {
        const pool = await sql.connect(dbConfig);
        const bookId = req.params.id;

        const bookResult = await pool.request()
            .input('id', sql.Int, bookId)
            .query('SELECT * FROM books WHERE book_id = @id');

        if (bookResult.recordset.length === 0) {
            return res.status(404).json({
                message: 'Книгу не знайдено'
            });
        }

        const book = bookResult.recordset[0];

        const historyResult = await pool.request()
            .input('id', sql.Int, bookId)
            .query(`
                SELECT b.borrow_id, r.name as reader_name, l.name as librarian_name, 
                       b.date_borrow, b.date_return 
                FROM borrowings b
                JOIN readers r ON b.reader_id = r.reader_id
                LEFT JOIN librarians l ON b.librarian_id = l.librarian_id
                WHERE b.book_id = @id
                ORDER BY b.date_borrow DESC
            `);

        const responseData = {
            bookDetails: book,
            borrowHistory: historyResult.recordset
        };

        res.json(responseData);
    } catch (err) {
        console.error(err);
        res.status(500).json({error: err.message})
    }
})

/**
 * @swagger
 * /api/borrowings/return:
 *   post:
 *     summary: 2. Виконання процедури (return_book)
 *     description: Викликає збережену процедуру return_book для фіксації повернення книги.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/BookReturn'
 *     responses:
 *       '200':
 *         description: Книгу успішно повернуто
 *       '400':
 *         description: Помилка (наприклад, запису не існує)
 *       '500':
 *         description: Внутрішня помилка сервера
 */
app.post('/api/borrowings/return', async (req, res) => {
    try {
        const { borrowId, dateReturn } = req.body;
        const pool = await sql.connect(dbConfig);

        const result = await pool.request()
            .input('p_borrow_id', sql.Int, borrowId)
            .input('p_date_return', sql.Date, dateReturn)
            .execute('return_book');

        if (result.recordset && result.recordset.length > 0) {
            const procedureResult = result.recordset[0];

            if (procedureResult.Status === 'Error') {
                return res.status(404).json(procedureResult);
            }

            return res.json(procedureResult);
        }

        res.json({ message: 'Процедура виконана, але даних не повернуто.' });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * @swagger
 * /api/stats/low-stock:
 *   get:
 *     summary: 3a. Виконання скалярної функції (count_books_below_quantity)
 *     description: Підраховує кількість книг, залишок яких менше заданого числа.
 *     parameters:
 *       - in: query
 *         name: threshold
 *         schema:
 *           type: integer
 *         required: true
 *         description: Поріг кількості (наприклад, 5)
 *     responses:
 *       '200':
 *         description: Результат підрахунку
 */
app.get('/api/stats/low-stock', async (req, res) => {
    try {
        const threshold = req.query.threshold || 5;
        const pool = await sql.connect(dbConfig);

        const result = await pool.request()
            .input('qty', sql.Int, threshold)
            .query('SELECT dbo.count_books_below_quantity(@qty) AS count');

        res.json({
            threshold: threshold,
            booksCount: result.recordset[0].count
        });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * @swagger
 * /api/stats/book-history-report:
 *   get:
 *     summary: 3b. Виконання табличної функції (get_borrowings_info_for_book)
 *     description: Отримує звіт по конкретній назві книги, використовуючи табличну функцію.
 *     parameters:
 *       - in: query
 *         name: title
 *         schema:
 *           type: string
 *         required: true
 *         description: Назва книги (наприклад, 'Кобзар')
 *     responses:
 *       '200':
 *         description: Табличні дані
 */
app.get('/api/stats/book-history-report', async (req, res) => {
    try {
        const title = req.query.title;
        if (!title) return res.status(400).json({error: "Parameter 'title' is required"});

        const pool = await sql.connect(dbConfig);

        const result = await pool.request()
            .input('title', sql.NVarChar, title)
            .query('SELECT * FROM dbo.get_borrowings_info_for_book(@title)');

        res.json(result.recordset);

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * @swagger
 * /api/books/{id}/update-quantity:
 *   put:
 *     summary: 4. Обробка виключної ситуації з БД
 *     description: >
 *       Спроба оновити кількість книг. Якщо передати від'ємне число, спрацює CHECK constraint в БД,
 *       і сервер поверне оброблену помилку.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorTest'
 *     responses:
 *       '400':
 *         description: Помилка валідації БД (CHECK constraint)
 *       '200':
 *         description: Успішне оновлення
 */

app.put('/api/books/:id/update-quantity', async (req, res) => {
    try {
        const bookId = req.params.id;
        const { quantity } = req.body;
        const pool = await sql.connect(dbConfig);

        await pool.request()
            .input('id', sql.Int, bookId)
            .input('qty', sql.Int, quantity)
            .query('UPDATE books SET quantity = @qty WHERE book_id = @id');

        res.json({ message: 'Кількість успішно оновлено' });

    } catch (err) {
        console.error("SQL Error captured:", err.message);

        if (err.number === 547) {
            return res.status(400).json({
                status: 'error',
                source: 'Database Constraint Violation',
                message: 'Неможливо встановити вказану кількість. Значення порушує правило перевірки (має бути >= 0).',
                originalError: err.message
            });
        }

        res.status(500).json({
            status: 'error',
            message: 'Внутрішня помилка бази даних',
            details: err.message
        });
    }
});

app.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
    console.log(`Swagger Docs available at http://localhost:${port}/api-docs`);
});
