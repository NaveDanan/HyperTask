export interface HyperKeycloakSession {
  /** Server origin that issued the session; the renderer hands it off only to that server. */
  origin: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  expiresAt: number;
}

export interface HyperKeycloakSettings {
  keycloak: boolean;
  email: boolean;
}
