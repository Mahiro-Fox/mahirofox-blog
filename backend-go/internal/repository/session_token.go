package repository

import (
	"crypto/sha256"
	"encoding/hex"
)

// sessionTokenKey 返回会话 token 在数据库中的存储键。
// 只落 SHA-256，避免数据库泄露时攻击者能直接拿表里的值冒用未过期会话。
func sessionTokenKey(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
