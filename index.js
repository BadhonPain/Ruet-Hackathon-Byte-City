
import express from 'express'
import cors from 'cors'
import 'dotenv/config'

const app = express()
const port = process.env.PORT || 5000

// Middleware
app.use(express.json())
app.use(cors())

// Health check (required for submission)
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok'
    })
})

// Root route
app.get('/', (req, res) => {
    res.send('Welcome to Byte City Hackathon!')
})

// API routes will be added here
// app.use('/api/users', userRoutes)
// app.use('/api/tasks', taskRoutes)

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found'
    })
})

// Global error handler
app.use((err, req, res, next) => {
    console.error(err)

    res.status(err.status || 500).json({
        error: err.message || 'Internal server error'
    })
})

// Start server
async function startServer() {
    try {
        // Connect database here if required
        // await connectToMongoDB()

        app.listen(port, () => {
            console.log(`Server running on port ${port}`)
        })
    } catch (err) {
        console.error('Failed to start application:', err)
        process.exit(1)
    }
}

startServer()
