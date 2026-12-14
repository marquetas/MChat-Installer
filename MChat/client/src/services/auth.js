import { api } from './api.js';

export const auth = {
  login: (email, password) => api.login({ email, password }),
  register: (username, email, password) => api.register({ username, email, password }),
  logout: () => api.logout()
};
