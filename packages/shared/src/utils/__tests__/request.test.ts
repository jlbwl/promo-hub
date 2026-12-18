import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import axios, { type AxiosInstance } from 'axios'

vi.mock('axios')

describe('request module', () => {
  const mockAxios = vi.mocked(axios, true)
  const axiosPostMock = mockAxios.post as unknown as Mock
  // instance 需可被当函数调用（401 续期后重放 instance(config)），因此基于 vi.fn() 组合
  const mockAxiosInstanceFn = vi.fn()
  const mockAxiosInstance = Object.assign(mockAxiosInstanceFn, {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      request: {
        use: vi.fn(),
      },
      response: {
        use: vi.fn(),
      },
    },
  })

  let get: Mock
  let post: Mock
  let put: Mock
  let del: Mock
  let requestInterceptor: Mock
  let requestErrorInterceptor: Mock
  let responseSuccessInterceptor: Mock
  let responseErrorInterceptor: Mock
  let setSessionExpiredHandler: (handler: (() => void) | null) => void

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()

    // Setup mocks before importing the module
    mockAxios.create.mockReturnValue(mockAxiosInstance as unknown as AxiosInstance)
    mockAxiosInstance.interceptors.request.use.mockImplementation((success, error) => {
      requestInterceptor = success
      requestErrorInterceptor = error
      return success
    })
    mockAxiosInstance.interceptors.response.use.mockImplementation((success, error) => {
      responseSuccessInterceptor = success
      responseErrorInterceptor = error
      return [success, error] as unknown as number
    })

    // Dynamically import the module after mocks are set up
    const module = await import('../request')
    get = module.get as unknown as Mock
    post = module.post as unknown as Mock
    put = module.put as unknown as Mock
    del = module.del as unknown as Mock
    setSessionExpiredHandler = module.setSessionExpiredHandler
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('request creation', () => {
    it('should create axios instance with correct config', () => {
      expect(axios.create).toHaveBeenCalled()
      expect(mockAxiosInstance.interceptors.request.use).toHaveBeenCalled()
      expect(mockAxiosInstance.interceptors.response.use).toHaveBeenCalled()
    })

    it('should use /api as default base URL', () => {
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({
          baseURL: '/api',
        })
      )
    })

    it('should set timeout to 30000ms', () => {
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({
          timeout: 30000,
        })
      )
    })

    it('should set correct default headers', () => {
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: {
            'Content-Type': 'application/json',
          },
        })
      )
    })
  })

  describe('request interceptors', () => {
    beforeEach(() => {
      vi.stubGlobal('localStorage', {
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
      })
    })

    it('should add Authorization header when token exists', async () => {
      const mockConfig = { headers: {} }

      vi.mocked(localStorage.getItem).mockReturnValue('test-token')
      const result = await requestInterceptor(mockConfig)

      expect(result.headers.Authorization).toBe('Bearer test-token')
    })

    it('should not add Authorization header when token does not exist', async () => {
      const mockConfig = { headers: {} }

      vi.mocked(localStorage.getItem).mockReturnValue(null)
      const result = await requestInterceptor(mockConfig)

      expect(result.headers.Authorization).toBeUndefined()
    })

    it('should attach Authorization for sms send so the server can resolve the session phone', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue('test-token')
      const result = await requestInterceptor({ method: 'post', url: '/admin/sms/send', headers: {} })

      expect(result.headers.Authorization).toBe('Bearer test-token')
    })

    it('should keep skipping Authorization for login endpoints', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue('test-token')
      const result = await requestInterceptor({ method: 'post', url: '/admin/login', headers: {} })

      expect(result.headers.Authorization).toBeUndefined()
    })

    it('should preserve existing config', async () => {
      const mockConfig = { headers: { 'X-Custom': 'value' } }

      vi.mocked(localStorage.getItem).mockReturnValue(null)
      const result = await requestInterceptor(mockConfig)

      expect(result.headers['X-Custom']).toBe('value')
    })

    it('should add cache-busting _t for realtime GET endpoints', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(null)

      for (const url of ['/orders', '/orders/stats', '/cart', '/user/orders/deleted']) {
        const result = await requestInterceptor({ method: 'get', url, headers: {} })
        expect(result.params?._t).toEqual(expect.any(Number))
      }
    })

    it('should not add _t for catalog GET endpoints', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(null)

      for (const url of ['/products', '/products/123', '/categories', '/share/product/1']) {
        const result = await requestInterceptor({ method: 'get', url, headers: {} })
        expect(result.params?._t).toBeUndefined()
      }
    })

    it('should not add _t for non-GET requests', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(null)
      const result = await requestInterceptor({ method: 'post', url: '/orders', headers: {} })

      expect(result.params?._t).toBeUndefined()
    })

    it('should not leak refresh token while access token is still valid', async () => {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
      const validToken = `header.${payload}.signature`
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === 'user_token') return validToken
        if (key === 'user_refresh_token') return 'refresh-token'
        return null
      })

      const result = await requestInterceptor({ method: 'get', url: '/products', headers: {} })

      expect(result.headers.Authorization).toBe(`Bearer ${validToken}`)
      expect(result.headers['X-Refresh-Token']).toBeUndefined()
    })

    it('should send refresh token only when access token is expired', async () => {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 }))
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
      const expiredToken = `header.${payload}.signature`
      vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
        if (key === 'user_token') return expiredToken
        if (key === 'user_refresh_token') return 'refresh-token'
        return null
      })

      const result = await requestInterceptor({ method: 'post', url: '/orders', headers: {} })

      expect(result.headers['X-Refresh-Token']).toBe('refresh-token')
    })

    it('should pass through request errors', async () => {
      const testError = new Error('Test request error')

      await expect(requestErrorInterceptor(testError)).rejects.toEqual(testError)
    })
  })

  describe('response interceptors - success', () => {
    beforeEach(() => {
      vi.stubGlobal('localStorage', {
        getItem: vi.fn(),
        setItem: vi.fn(),
        removeItem: vi.fn(),
        clear: vi.fn(),
      })
      vi.stubGlobal('window', {
        location: {
          pathname: '/dashboard',
          reload: vi.fn(),
          replace: vi.fn(),
        },
      })
    })

    it('should return response when code is 0', async () => {
      const mockResponse = {
        data: {
          code: 0,
          message: 'success',
          data: { id: 1 },
        },
      }

      const result = await responseSuccessInterceptor(mockResponse)
      expect(result).toEqual(mockResponse)
    })

    it('should return blob response without parsing ApiResponse', async () => {
      // 文件下载（CSV 导出）：响应体不是 ApiResponse，必须先于 code 判定放行
      const blob = new Blob(['\uFEFF"操作时间"'], { type: 'text/csv' })
      const mockResponse = {
        data: blob,
        config: { responseType: 'blob' },
      }

      const result = await responseSuccessInterceptor(mockResponse)
      expect(result).toEqual(mockResponse)
    })

    it('should reject when code is not 0', async () => {
      const mockResponse = {
        data: {
          code: 400,
          message: 'Bad request',
          data: null,
        },
      }

      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('Bad request')
    })

    it('should reject with default message when no message provided', async () => {
      const mockResponse = {
        data: {
          code: 400,
          data: null,
        },
      }

      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('请求失败')
    })

    it('should handle 401 error on non-login page', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      const mockResponse = {
        data: {
          code: 401,
          message: 'Unauthorized',
        },
        config: { headers: {}, url: '/orders' },
      }

      // 无 refresh token 可用：清除当前应用登录态并交给会话失效处理器引导登录
      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('未登录或会话已过期')
      expect(localStorage.removeItem).toHaveBeenCalledWith('token')
      expect(localStorage.removeItem).toHaveBeenCalledWith('refresh_token')
      // 登录态按应用隔离：只清理当前应用（测试环境按用户端处理），
      // 不得误清 admin/manager 端，否则同域多端会被一端 401 连带登出
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_token')
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_refresh_token')
      expect(localStorage.removeItem).not.toHaveBeenCalledWith('manager_token')
      expect(localStorage.removeItem).not.toHaveBeenCalledWith('admin_token')
      // 登出必须原子化：身份信息与登录类型随 token 一起清除，
      // 否则 user_info 残留导致 getUserId() 非空，页面带失效身份反复请求触发 401 重载循环
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_info')
      expect(localStorage.removeItem).toHaveBeenCalledWith('login_type')
      expect(expiredHandler).toHaveBeenCalledTimes(1)
      // 不整页刷新，避免丢失正在填写的表单
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should not reload on 401 when on login page', async () => {
      window.location.pathname = '/login'
      const mockResponse = {
        data: {
          code: 401,
          message: 'Unauthorized',
        },
      }

      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('Unauthorized')
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should refresh token and replay request when refresh token exists on 401', async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'valid-refresh' : key === 'user_token' ? 'old-token' : null
      )
      // refreshTokens 内部使用裸 axios.post 调用刷新端点
      axiosPostMock.mockResolvedValue({
        data: { code: 0, data: { token: 'new-token', refreshToken: 'new-refresh' } },
      })
      // 重放请求成功
      mockAxiosInstanceFn.mockResolvedValue({
        data: { code: 0, message: 'ok', data: {} },
        config: {},
        headers: {},
        status: 200,
      })

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      const result = await responseSuccessInterceptor(mockResponse)

      expect(mockAxios.post).toHaveBeenCalledWith(
        expect.stringContaining('/auth/refresh'),
        expect.objectContaining({ refreshToken: 'valid-refresh' }),
        expect.anything()
      )
      const replayConfig = mockAxiosInstanceFn.mock.calls[0][0]
      expect(replayConfig.headers.Authorization).toBe('Bearer new-token')
      expect((result as { data: { code: number } }).data.code).toBe(0)
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should refresh and replay when HTTP 401 with refresh token', async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'valid-refresh' : 'old-token'
      )
      axiosPostMock.mockResolvedValue({
        data: { code: 0, data: { token: 'new-token', refreshToken: 'new-refresh' } },
      })
      mockAxiosInstanceFn.mockResolvedValue({
        data: { code: 0, message: 'ok', data: {} },
        config: {},
        headers: {},
        status: 200,
      })

      const mockError = {
        response: { status: 401, data: { message: 'token expired' } },
        config: { headers: {}, url: '/orders' },
      }
      const result = await responseErrorInterceptor(mockError)

      expect(axiosPostMock).toHaveBeenCalled()
      const replayConfig = mockAxiosInstanceFn.mock.calls[0][0]
      expect(replayConfig.headers.Authorization).toBe('Bearer new-token')
      expect((result as { data: { code: number } }).data.code).toBe(0)
    })

    it('should keep session when replay fails after successful refresh', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'valid-refresh' : 'old-token'
      )
      axiosPostMock.mockResolvedValue({
        data: { code: 0, data: { token: 'new-token' } },
      })
      // 重放请求失败（网络抖动）：刷新本身成功，不应登出
      mockAxiosInstanceFn.mockRejectedValue(new Error('replay failed'))

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('replay failed')
      expect(expiredHandler).not.toHaveBeenCalled()
      expect(localStorage.removeItem).not.toHaveBeenCalled()
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should keep session and reject retryable error when refresh hits network failure', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'valid-refresh' : 'old-token'
      )
      // 无 response：超时/断网，无法判定凭证是否有效
      axiosPostMock.mockRejectedValue(new Error('timeout of 30000ms exceeded'))

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      const error = await responseSuccessInterceptor(mockResponse).catch((e: Error & { sessionRetained?: boolean }) => e)

      expect((error as Error).message).toBe('网络异常，请稍后重试')
      expect((error as Error & { sessionRetained?: boolean }).sessionRetained).toBe(true)
      expect(expiredHandler).not.toHaveBeenCalled()
      expect(localStorage.removeItem).not.toHaveBeenCalled()
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should keep session when refresh endpoint returns 5xx', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'valid-refresh' : 'old-token'
      )
      axiosPostMock.mockRejectedValue(
        Object.assign(new Error('Request failed with status code 502'), {
          response: { status: 502, data: { message: 'Bad Gateway' } },
        })
      )

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('网络异常，请稍后重试')
      expect(expiredHandler).not.toHaveBeenCalled()
      expect(localStorage.removeItem).not.toHaveBeenCalled()
    })

    it('should log out when refresh endpoint explicitly rejects the token with 401', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'stale-refresh' : 'old-token'
      )
      axiosPostMock.mockRejectedValue(
        Object.assign(new Error('刷新令牌无效或已过期'), {
          response: { status: 401, data: { code: 401, message: '刷新令牌无效或已过期' } },
        })
      )

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('刷新令牌无效或已过期')
      expect(expiredHandler).toHaveBeenCalledTimes(1)
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_token')
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_refresh_token')
      expect(window.location.reload).not.toHaveBeenCalled()
    })

    it('should log out when refresh returns business code 401 with HTTP 200', async () => {
      const expiredHandler = vi.fn()
      setSessionExpiredHandler(expiredHandler)
      vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
        key === 'user_refresh_token' ? 'stale-refresh' : 'old-token'
      )
      axiosPostMock.mockResolvedValue({
        data: { code: 401, message: '刷新令牌无效或已过期' },
      })

      const mockResponse = {
        data: { code: 401, message: 'Unauthorized' },
        config: { headers: {}, url: '/orders' },
      }
      await expect(responseSuccessInterceptor(mockResponse)).rejects.toThrow('刷新令牌无效或已过期')
      expect(expiredHandler).toHaveBeenCalledTimes(1)
      expect(localStorage.removeItem).toHaveBeenCalledWith('user_token')
    })
  })

  describe('response interceptors - error', () => {
    it('should extract error message from response data', async () => {
      const mockError = {
        response: {
          data: {
            message: 'Custom error message',
          },
        },
      }

      await expect(responseErrorInterceptor(mockError)).rejects.toThrow('Custom error message')
    })

    it('should use error message when no response data', async () => {
      const mockError = {
        message: 'Network Error',
      }

      await expect(responseErrorInterceptor(mockError)).rejects.toThrow('Network Error')
    })

    it('should use default message when no message available', async () => {
      const mockError = {}

      await expect(responseErrorInterceptor(mockError)).rejects.toThrow('网络错误')
    })
  })

  describe('request methods', () => {
    beforeEach(() => {
      const mockSuccessResponse = {
        data: {
          code: 0,
          message: 'success',
          data: { id: 1 },
        },
      }
      mockAxiosInstance.get.mockResolvedValue(mockSuccessResponse)
      mockAxiosInstance.post.mockResolvedValue(mockSuccessResponse)
      mockAxiosInstance.put.mockResolvedValue(mockSuccessResponse)
      mockAxiosInstance.delete.mockResolvedValue(mockSuccessResponse)
    })

    it('should send GET request with params', async () => {
      const params = { page: 1, pageSize: 10 }
      const result = await get('/test', params)

      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/test', { params })
      expect(result).toEqual({
        code: 0,
        message: 'success',
        data: { id: 1 },
      })
    })

    it('should send GET request without params', async () => {
      const result = await get('/test')

      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/test', { params: undefined })
      expect(result.code).toBe(0)
    })

    it('should send GET request with custom config', async () => {
      const params = { page: 1, pageSize: 10 }
      const config = { headers: { 'X-Custom': 'value' } }
      const result = await get('/test', params, config)

      expect(mockAxiosInstance.get).toHaveBeenCalledWith('/test', { ...config, params })
      expect(result.code).toBe(0)
    })

    it('should send POST request with data', async () => {
      const data = { name: 'test' }
      const result = await post('/test', data)

      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/test', data, undefined)
      expect(result.code).toBe(0)
    })

    it('should send POST request with custom config', async () => {
      const data = { name: 'test' }
      const config = { headers: { 'X-Custom': 'value' } }
      const result = await post('/test', data, config)

      expect(mockAxiosInstance.post).toHaveBeenCalledWith('/test', data, config)
      expect(result.code).toBe(0)
    })

    it('should send PUT request with data', async () => {
      const data = { id: 1, name: 'updated' }
      const result = await put('/test/1', data)

      expect(mockAxiosInstance.put).toHaveBeenCalledWith('/test/1', data, undefined)
      expect(result.code).toBe(0)
    })

    it('should send PUT request without data', async () => {
      const result = await put('/test/1')

      expect(mockAxiosInstance.put).toHaveBeenCalledWith('/test/1', undefined, undefined)
      expect(result.code).toBe(0)
    })

    it('should send PUT request with custom config', async () => {
      const data = { id: 1, name: 'updated' }
      const config = { headers: { 'X-Custom': 'value' } }
      const result = await put('/test/1', data, config)

      expect(mockAxiosInstance.put).toHaveBeenCalledWith('/test/1', data, config)
      expect(result.code).toBe(0)
    })

    it('should send DELETE request with data', async () => {
      const data = { reason: 'deleted' }
      const result = await del('/test/1', data)

      expect(mockAxiosInstance.delete).toHaveBeenCalledWith('/test/1', { data: data })
      expect(result.code).toBe(0)
    })

    it('should send DELETE request without data', async () => {
      const result = await del('/test/1')

      expect(mockAxiosInstance.delete).toHaveBeenCalledWith('/test/1', { data: undefined })
      expect(result.code).toBe(0)
    })

    it('should send DELETE request with custom config', async () => {
      const data = { reason: 'deleted' }
      const config = { headers: { 'X-Custom': 'value' } }
      const result = await del('/test/1', data, config)

      expect(mockAxiosInstance.delete).toHaveBeenCalledWith('/test/1', { ...config, data: data })
      expect(result.code).toBe(0)
    })
  })

  describe('error cases', () => {
    beforeEach(() => {
      const mockError = new Error('Network Error')
      mockAxiosInstance.get.mockRejectedValue(mockError)
      mockAxiosInstance.post.mockRejectedValue(mockError)
      mockAxiosInstance.put.mockRejectedValue(mockError)
      mockAxiosInstance.delete.mockRejectedValue(mockError)
    })

    it('should reject on GET request error', async () => {
      await expect(get('/test')).rejects.toThrow()
    })

    it('should reject on POST request error', async () => {
      await expect(post('/test')).rejects.toThrow()
    })

    it('should reject on PUT request error', async () => {
      await expect(put('/test/1')).rejects.toThrow()
    })

    it('should reject on DELETE request error', async () => {
      await expect(del('/test/1')).rejects.toThrow()
    })
  })
})
