package model

import "time"

// ViewerModel 3D 预览器模型（GORM 映射）。
// slug 是对外 id：公开接口用它代替自增主键。
// 旧版 VRMA / 部件 / 预设等历史列仍保留在数据库中，不再映射或对外返回。
type ViewerModel struct {
	ID   uint64 `gorm:"primaryKey;autoIncrement" json:"-"`
	Slug string `gorm:"type:varchar(64);uniqueIndex;not null" json:"id"`
	Name string `gorm:"type:varchar(64);not null" json:"name"`
	URL  string `gorm:"type:text;not null" json:"url"`
	// ThumbnailURL 后台列表缩略图，可为空
	ThumbnailURL string `gorm:"type:text" json:"thumbnailUrl,omitempty"`
	// BundleURL Unity Animator Bundle 的 JSON 地址，必填
	BundleURL string `gorm:"type:text" json:"bundleUrl"`
	// Enabled 不写 default:true：GORM 遇到带默认值的零值会跳过插入，
	// 导致「创建时就停用」被数据库默认值改回 true。默认值由 service 层给出。
	Enabled   bool `gorm:"not null" json:"enabled"`
	SortOrder int  `gorm:"not null;default:0" json:"sortOrder"`
	// AssetsVersion 手动维护的资源版本，前端拼到远程资源 URL 上刷新缓存
	AssetsVersion int       `gorm:"not null;default:0" json:"assetsVersion"`
	CreatedAt     time.Time `gorm:"not null;default:now()" json:"createdAt"`
	UpdatedAt     time.Time `gorm:"not null;default:now()" json:"updatedAt"`
}

// ViewerModelInput 创建模型的入参
type ViewerModelInput struct {
	Slug          string `json:"slug" binding:"required"`
	Name          string `json:"name" binding:"required"`
	URL           string `json:"url" binding:"required"`
	BundleURL     string `json:"bundleUrl" binding:"required"`
	ThumbnailURL  string `json:"thumbnailUrl"`
	Enabled       *bool  `json:"enabled"`
	SortOrder     *int   `json:"sortOrder"`
	AssetsVersion *int   `json:"assetsVersion"`
}

// ViewerModelUpdate 更新模型的入参（指针字段区分"未提供"和"零值"）
type ViewerModelUpdate struct {
	Name          *string `json:"name"`
	URL           *string `json:"url"`
	BundleURL     *string `json:"bundleUrl"`
	ThumbnailURL  *string `json:"thumbnailUrl"`
	Enabled       *bool   `json:"enabled"`
	SortOrder     *int    `json:"sortOrder"`
	AssetsVersion *int    `json:"assetsVersion"`
}

// ViewerModelPatch 部分更新用的类型化补丁（nil 表示不更新）
type ViewerModelPatch struct {
	Name          *string    `json:"name" gorm:"type:varchar(64)"`
	URL           *string    `json:"url" gorm:"type:text"`
	BundleURL     *string    `json:"bundleUrl" gorm:"type:text"`
	ThumbnailURL  *string    `json:"thumbnailUrl" gorm:"type:text"`
	Enabled       *bool      `json:"enabled"`
	SortOrder     *int       `json:"sortOrder"`
	AssetsVersion *int       `json:"assetsVersion"`
	UpdatedAt     *time.Time `json:"-" gorm:"type:timestamptz"`
}
