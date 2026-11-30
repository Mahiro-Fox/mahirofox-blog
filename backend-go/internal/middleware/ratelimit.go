package middleware

import (
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"

	"mahirofox-blog/backend-go/internal/ratelimit"
)

// RateLimit 按客户端 IP 做固定窗口限流。公开写接口用，避免绕过 Next 层内存限流。
// client 非空时计数存 Redis（多实例共享），Redis 异常时自动回退进程内计数；
// scope 用于区分不同限流器，避免不同接口的计数互相污染。
func RateLimit(client *redis.Client, scope string, max int, window time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		res := ratelimit.Allow(c.Request.Context(), client, scope+":"+c.ClientIP(), max, window)
		if res.Allowed {
			c.Next()
			return
		}

		retryAfter := int(res.RetryAfter.Seconds())
		if retryAfter < 1 {
			retryAfter = 1
		}
		c.Header("Retry-After", strconv.Itoa(retryAfter))
		c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
			"error": "请求过于频繁，请稍后再试",
		})
	}
}
