import helmet from 'helmet';
import express from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import { isSwaggerEnabled, swaggerSpec } from './config/swagger';
import { env } from "./config/env";
import { routes } from './routes';
import { errorMiddleware } from './middlewares/errorMiddleware';
import {
  serveServiceRequestCompletionImage,
  serveServiceRequestImage,
} from "./controllers/mediaController";
import { authMiddleware } from "./middlewares/authMiddleware";
import { mediaReadRateLimit } from "./middlewares/rateLimitMiddleware";

const app = express();

app.set("trust proxy", env.TRUST_PROXY_HOPS);

app.use(
  helmet({
    crossOriginResourcePolicy: false,
  })
);

app.use(
  cors({
    origin: env.WEB_URL,
    credentials: true,
  })
);
app.use(express.json({ limit: env.JSON_BODY_LIMIT }));

app.get('/health', (request, response) => {
  return response.json({
    status: 'OK',
    message: 'Urbanize API is running',
  });
});

app.get(
  "/uploads/service-request-completions/:fileName",
  authMiddleware,
  mediaReadRateLimit,
  serveServiceRequestCompletionImage,
);

app.get(
  "/uploads/:fileName",
  authMiddleware,
  mediaReadRateLimit,
  serveServiceRequestImage,
);

if (isSwaggerEnabled()) {
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}
app.use('/api', routes);

app.use(errorMiddleware);

export { app };
