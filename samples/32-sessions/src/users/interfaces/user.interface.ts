export interface User {
  id: string;
  email: string;
  name: string;
}

export interface StoredUser extends User {
  passwordHash: string;
}
