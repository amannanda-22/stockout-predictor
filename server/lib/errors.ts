export class HttpError extends Error {
  constructor(public status: 400 | 401 | 404 | 409 | 422 | 429 | 501 | 503, public code: string, message: string) {
    super(message);
  }
}
