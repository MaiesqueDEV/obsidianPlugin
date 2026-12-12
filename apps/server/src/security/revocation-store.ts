/**
 * Cache leve em memória para revogação instantânea de dispositivos e famílias de sessão,
 * impedindo que um Access Token ainda dentro dos 15 minutos continue válido após revogação.
 */
export interface RevocationStore {
  revokeDevice(deviceId: string, ttlSeconds: number): void;
  revokeFamily(familyId: string, ttlSeconds: number): void;
  isDeviceRevoked(deviceId: string): boolean;
  isFamilyRevoked(familyId: string): boolean;
  pruneExpired(): void;
}

export class InMemoryRevocationStore implements RevocationStore {
  private readonly revokedDevices = new Map<string, number>();
  private readonly revokedFamilies = new Map<string, number>();

  revokeDevice(deviceId: string, ttlSeconds: number): void {
    this.revokedDevices.set(deviceId, Date.now() + ttlSeconds * 1000);
  }

  revokeFamily(familyId: string, ttlSeconds: number): void {
    this.revokedFamilies.set(familyId, Date.now() + ttlSeconds * 1000);
  }

  isDeviceRevoked(deviceId: string): boolean {
    const expiresAt = this.revokedDevices.get(deviceId);
    if (expiresAt === undefined) {
      return false;
    }
    if (Date.now() > expiresAt) {
      this.revokedDevices.delete(deviceId);
      return false;
    }
    return true;
  }

  isFamilyRevoked(familyId: string): boolean {
    const expiresAt = this.revokedFamilies.get(familyId);
    if (expiresAt === undefined) {
      return false;
    }
    if (Date.now() > expiresAt) {
      this.revokedFamilies.delete(familyId);
      return false;
    }
    return true;
  }

  pruneExpired(): void {
    const now = Date.now();
    for (const [key, exp] of this.revokedDevices.entries()) {
      if (now > exp) this.revokedDevices.delete(key);
    }
    for (const [key, exp] of this.revokedFamilies.entries()) {
      if (now > exp) this.revokedFamilies.delete(key);
    }
  }
}
