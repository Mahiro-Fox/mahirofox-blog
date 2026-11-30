// Package cache 提供可选的 Redis 客户端。
// Redis 只是增强项：未配置或连接失败时返回 nil，调用方自动降级为进程内实现。
package cache

import (
	"context"
	"log"
	"time"

	"github.com/redis/go-redis/v9"
)

// pingTimeout 建连探测超时，避免 Redis 不可达时拖慢启动
const pingTimeout = 3 * time.Second

// NewClient 创建并验证 Redis 连接；addr 为空或连接失败时返回 nil（不阻断启动）
func NewClient(addr, password string) *redis.Client {
	if addr == "" {
		return nil
	}
	client := redis.NewClient(&redis.Options{Addr: addr, Password: password})
	ctx, cancel := context.WithTimeout(context.Background(), pingTimeout)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		log.Printf("[cache] Redis 连接失败（%s），已降级为进程内实现：%v", addr, err)
		_ = client.Close()
		return nil
	}
	log.Printf("[cache] Redis 已连接：%s", addr)
	return client
}
