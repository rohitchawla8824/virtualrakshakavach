export const PASSWORD_LENGTH_ERROR = 'Password must be between 6 and 12 characters.';

export function hasValidPasswordLength(password: string) {
  return password.length >= 6 && password.length <= 12;
}
