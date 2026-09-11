import type { IAuthRepository } from '../interfaces/IAuthRepository'
import type { User, LoginDTO, RegisterDTO, AuthSession, ApiAuthResponse } from '~/types/auth'
import { useMockDataStore } from '../mock/MockDataStore'

// Cookie keys for token persistence
const ACCESS_TOKEN_KEY = 'afrimart_access_token'
const REFRESH_TOKEN_KEY = 'afrimart_refresh_token'

export class ApiAuthRepository implements IAuthRepository {

 private getApiBase(): string {
  const config = useRuntimeConfig()
  return ((config.public?.apiBase as string) || '').replace(/\/$/, '')
}

  private getAccessToken(): string | null {
    try {
      const cookie = useCookie(ACCESS_TOKEN_KEY)
      return cookie.value || null
    } catch {
      return null
    }
  }

  private setAccessToken(token: string | null): void {
    try {
      const cookie = useCookie(ACCESS_TOKEN_KEY, { maxAge: 3600, path: '/', sameSite: 'lax' })
      cookie.value = token
    } catch {
      // SSR context where useCookie may not be available
    }
  }

  private getRefreshTokenValue(): string | null {
    try {
      const cookie = useCookie(REFRESH_TOKEN_KEY)
      return cookie.value || null
    } catch {
      return null
    }
  }

  private setRefreshToken(token: string | null): void {
    try {
      const cookie = useCookie(REFRESH_TOKEN_KEY, { maxAge: 60 * 60 * 24 * 60, path: '/', sameSite: 'lax' })
      cookie.value = token
    } catch {
      // SSR context where useCookie may not be available
    }
  }

  private extractError(err: any, fallback: string): string {
    return err?.data?.error || err?.data?.message || err?.message || fallback
  }

  /**
   * Performs an authenticated fetch. If the request fails with 401,
   * attempts to refresh the access token and retries the request once.
   */
  private async authenticatedFetch<T>(endpoint: string, options: Record<string, any> = {}): Promise<T> {
    const apiBase = this.getApiBase()
    const url = `${apiBase}/${endpoint.replace(/^\//, '')}`

    const token = this.getAccessToken()
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    try {
      return await $fetch<T>(url, {
        ...options,
        headers
      })
    } catch (err: any) {
      // If 401 and we have a refresh token, try to refresh
      const status = err?.response?.status || err?.statusCode || err?.status
      if (status === 401 && this.getRefreshTokenValue()) {
        const refreshed = await this.tryRefreshToken()
        if (refreshed) {
          // Retry with new token
          const newToken = this.getAccessToken()
          if (newToken) {
            headers.Authorization = `Bearer ${newToken}`
          }
          return await $fetch<T>(url, {
            ...options,
            headers
          })
        }
      }
      throw err
    }
  }

  /**
   * Attempts to use the refresh token to get a new access token.
   * Returns true if successful, false otherwise.
   */
  private async tryRefreshToken(): Promise<boolean> {
    const refreshToken = this.getRefreshTokenValue()
    if (!refreshToken) return false

    const apiBase = this.getApiBase()
    try {
      const res = await $fetch<{ token: string }>(`${apiBase}/api/refresh`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${refreshToken}`
        }
      })

      if (res?.token) {
        this.setAccessToken(res.token)
        return true
      }
      return false
    } catch {
      // Refresh token is invalid or expired — clear everything
      this.clearTokens()
      return false
    }
  }

  private clearTokens(): void {
    this.setAccessToken(null)
    this.setRefreshToken(null)
  }

  async login(dto: LoginDTO): Promise<AuthSession> {
    const { user, isLoggedIn } = useMockDataStore()
    const apiBase = this.getApiBase()

    try {
      const url = `${apiBase}/api/auth/login`
      const res = await $fetch<ApiAuthResponse>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          email: dto.email.trim(),
          password: dto.password.trim()
        }
      })

      if (!res || !res.token) {
        throw new Error('Invalid backend login response: missing authentication token.')
      }

      // Persist tokens in cookies
      this.setAccessToken(res.token)
      this.setRefreshToken(res.refresh_token || null)

      // Resolve the username — try fetching profile if not in the login response
      let username = res.username || ''
      if (!username) {
        try {
          const profile = await this.getProfile()
          if (profile?.username) {
            username = profile.username
          }
        } catch {
          // Fallback if profile endpoint is not available
        }
      }

      if (!username) {
        username = res.name || (res.email ? res.email.split('@')[0] : '') || 'User'
      }

      const displayName = (username || 'User')
        .replace(/[._-]+/g, ' ')
        .replace(/\b\w/g, letter => letter.toUpperCase())

      const authenticatedUser: User = {
        id: res.id,
        username,
        name: displayName,
        email: res.email,
        role: 'buyer',
        created_at: res.created_at,
        updated_at: res.updated_at
      }

      user.value = authenticatedUser
      isLoggedIn.value = true

      return {
        user: { ...authenticatedUser },
        token: res.token,
        refreshToken: res.refresh_token
      }
    } catch (err: any) {
      this.clearTokens()
      isLoggedIn.value = false
      throw new Error(this.extractError(err, 'Authentication failed'))
    }
  }

  async register(dto: RegisterDTO): Promise<AuthSession> {
    const { user, isLoggedIn } = useMockDataStore()
    const apiBase = this.getApiBase()

    try {
      const url = `${apiBase}/api/auth/register`
      const res = await $fetch<ApiAuthResponse>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          username: dto.username.trim(),
          firstname: dto.firstName.trim(),
          Lastname: dto.lastName.trim(),
          email: dto.email.trim(),
          password: dto.password.trim()
        }
      })

      const registeredUser: User = {
        id: res?.id,
        username: dto.username.trim(),
        name: `${dto.firstName.trim()} ${dto.lastName.trim()}`,
        email: dto.email.trim(),
        role: 'buyer',
        created_at: res?.created_at,
        updated_at: res?.updated_at
      }

      // Only set logged-in state if the backend returned a token
      if (res && res.token) {
        this.setAccessToken(res.token)
        this.setRefreshToken(res.refresh_token || null)
        user.value = registeredUser
        isLoggedIn.value = true
        return {
          user: { ...registeredUser },
          token: res.token,
          refreshToken: res.refresh_token
        }
      }

      // Backend did not return tokens (register-only flow) — user must log in
      return {
        user: { ...registeredUser },
        token: ''
      }
    } catch (err: any) {
      this.clearTokens()
      isLoggedIn.value = false
      throw new Error(this.extractError(err, 'Registration failed'))
    }
  }

  async logout(): Promise<void> {
    const { user, isLoggedIn } = useMockDataStore()
    const refreshToken = this.getRefreshTokenValue()

    try {
      if (refreshToken) {
        const apiBase = this.getApiBase()
        await $fetch(`${apiBase}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${refreshToken}`
          }
        })
      }
    } catch {
      // Proceed with local logout even if revocation fails
    } finally {
      this.clearTokens()
      user.value = {
        username: '',
        name: '',
        email: '',
        role: 'buyer'
      }
      isLoggedIn.value = false
    }
  }

  async getCurrentSession(): Promise<User | null> {
    const { user, isLoggedIn } = useMockDataStore()

    // If already hydrated in memory, return it
    if (isLoggedIn.value && user.value.email) {
      return { ...user.value }
    }

    // Attempt to restore from persisted cookies
    const token = this.getAccessToken()
    if (!token) return null

    try {
      const profile = await this.getProfile()
      if (profile) {
        const displayName = (profile.username || 'User')
          .replace(/[._-]+/g, ' ')
          .replace(/\b\w/g, letter => letter.toUpperCase())

        const restoredUser: User = {
          username: profile.username,
          name: displayName,
          email: profile.email,
          role: 'buyer'
        }
        user.value = restoredUser
        isLoggedIn.value = true
        return { ...restoredUser }
      }
    } catch {
      // Token is invalid — clear state
      this.clearTokens()
      isLoggedIn.value = false
    }

    return null
  }

  async getProfile(): Promise<{ email: string; username: string }> {
    const { user } = useMockDataStore()

    const res = await this.authenticatedFetch<{ email: string; username: string }>('api/user/profile', {
      method: 'GET'
    })

    if (res) {
      user.value.email = res.email
      if (res.username) {
        user.value.username = res.username
        user.value.name = res.username
      }
    }

    return res
  }

  async updateUsername(newUsername: string): Promise<User> {
    const { user } = useMockDataStore()

    const trimmed = newUsername.trim()
    if (!trimmed) {
      throw new Error('username is required')
    }
    if (trimmed.length < 3) {
      throw new Error('username must be at least 3 characters long')
    }
    if (trimmed.length > 50) {
      throw new Error('username must not exceed 50 characters')
    }

    await this.authenticatedFetch('api/auth/username', {
      method: 'PUT',
      body: {
        username: trimmed
      }
    })

    user.value = {
      ...user.value,
      username: trimmed,
      name: trimmed
    }

    return { ...user.value }
  }

  async updatePassword(newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 8) {
      throw new Error('password must be at least 8 characters long')
    }

    await this.authenticatedFetch('api/auth/password', {
      method: 'PUT',
      body: {
        password: newPassword
      }
    })
  }
}
