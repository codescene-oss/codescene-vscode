export class MissingAuthTokenError extends Error {
  constructor(message = 'Token not available for refactoring operation') {
    super(message);
  }
}
