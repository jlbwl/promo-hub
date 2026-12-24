/**
 * 回归：multer 的 originalname 是 latin1 乱码，经 decodeMultipartFileName 还原为 UTF-8
 *
 * 用真实 multipart 报文（filename 为 UTF-8 字节）打到 multer 中间件，
 * 证明乱码发生在「multer/busboy 解码 filename」这一步，而不是 docx 解析或前端渲染。
 */
import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import multer from 'multer'
import { decodeMultipartFileName } from '../uploadFileName.js'

interface UploadedFile {
  originalname: string
  buffer: Buffer
}

function postMultipart(port: number, fileName: string): Promise<{ raw: string; decoded: string }> {
  const boundary = '----aiWorkbenchBoundary'
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\n`),
    Buffer.from(`Content-Disposition: form-data; name="docs"; filename="${fileName}"\r\n`),
    Buffer.from('Content-Type: application/octet-stream\r\n\r\n'),
    Buffer.from('PK'),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ])

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/upload',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': body.length
        }
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (error) {
            reject(error)
          }
        })
      }
    )
    request.on('error', reject)
    request.end(body)
  })
}

describe('multer 文件名乱码复现与修复', () => {
  it('filename 为 UTF-8 字节时 originalname 变成 latin1 乱码，解码后还原', async () => {
    const fileName = '12.24-财通不限三任意卡-数据-12299.docx'
    const app = express()
    const upload = multer({ storage: multer.memoryStorage() })
    app.post('/upload', upload.fields([{ name: 'docs', maxCount: 1 }]), (req, res) => {
      const files = req.files as Record<string, UploadedFile[]>
      const file = files.docs[0]
      res.json({ raw: file.originalname, decoded: decodeMultipartFileName(file.originalname) })
    })

    const server = app.listen(0)
    await once(server, 'listening')
    try {
      const { port } = server.address() as { port: number }
      const result = await postMultipart(port, fileName)

      // 根因证据：multer 交给业务层的名字不是原始中文
      expect(result.raw).not.toBe(fileName)
      expect(result.raw).toMatch(/[\u0080-\u009f]/)
      // 修复后：还原为浏览器侧真实文件名
      expect(result.decoded).toBe(fileName)
    } finally {
      server.close()
    }
  })
})
