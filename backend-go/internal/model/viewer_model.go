package model

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"time"
)

// ViewerPart 可显示/隐藏的部件，nodes 是该部件包含的网格节点名。
// JSON 结构与前端 ViewerPart 完全一致（src/lib/experience/viewer-model-types.ts）。
type ViewerPart struct {
	ID          string   `json:"id"`
	Nodes       []string `json:"nodes"`
	DefaultShow *bool    `json:"defaultShow,omitempty"`
}

// ViewerAnimation 可切换的动画条目，name 用于界面按钮。
// expressions 为该动画生效时的表情权重，boneRotations 用于补非 humanoid 骨骼的局部欧拉角。
type ViewerAnimation struct {
	Name          string                `json:"name"`
	URL           string                `json:"url"`
	Expressions   map[string]float64    `json:"expressions,omitempty"`
	BoneRotations map[string][3]float64 `json:"boneRotations,omitempty"`
}

// ViewerParts parts 列的 jsonb 类型
type ViewerParts []ViewerPart

func (p ViewerParts) Value() (driver.Value, error) {
	return json.Marshal(p)
}

func (p *ViewerParts) Scan(value any) error {
	return scanJSONB(value, p)
}

// ViewerAnimations animations 列的 jsonb 类型
type ViewerAnimations []ViewerAnimation

func (a ViewerAnimations) Value() (driver.Value, error) {
	return json.Marshal(a)
}

func (a *ViewerAnimations) Scan(value any) error {
	return scanJSONB(value, a)
}

// ViewerChains interactive_chains 列的 jsonb 类型（字符串数组）
type ViewerChains []string

func (c ViewerChains) Value() (driver.Value, error) {
	return json.Marshal(c)
}

func (c *ViewerChains) Scan(value any) error {
	return scanJSONB(value, c)
}

// scanJSONB 把 jsonb 列的原始字节反序列化到目标指针，null/空值视为空集。
func scanJSONB(value any, target any) error {
	if value == nil {
		return nil
	}
	b, ok := value.([]byte)
	if !ok {
		return fmt.Errorf("viewer model: 无法解析类型 %T", value)
	}
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return json.Unmarshal(b, target)
}

// ViewerModel 3D 预览器模型（GORM 映射）。
// slug 是对外 id：公开接口用它代替自增主键，切换模型/写预设目录都按它来。
type ViewerModel struct {
	ID   uint64 `gorm:"primaryKey;autoIncrement" json:"-"`
	Slug string `gorm:"type:varchar(64);uniqueIndex;not null" json:"id"`
	Name string `gorm:"type:varchar(64);not null" json:"name"`
	URL  string `gorm:"type:text;not null" json:"url"`
	// ThumbnailURL 后台列表缩略图，可为空
	ThumbnailURL string `gorm:"type:text" json:"thumbnailUrl,omitempty"`
	// BundleURL Unity Animator Bundle 的 JSON 地址，可为空
	BundleURL string `gorm:"type:text" json:"bundleUrl,omitempty"`
	// RotationY 个别导出器面向 +Z 时需要单独调整
	RotationY *float64 `gorm:"type:real" json:"rotationY,omitempty"`
	// PivotNode 取景与旋转圆心的参考节点名
	PivotNode string `gorm:"type:varchar(64)" json:"pivotNode,omitempty"`
	// InteractiveChains 可拖拽弹簧骨链根名前缀
	InteractiveChains ViewerChains     `gorm:"type:jsonb;not null;default:'[]'" json:"interactiveChains,omitempty"`
	Parts             ViewerParts      `gorm:"type:jsonb;not null;default:'[]'" json:"parts,omitempty"`
	Animations        ViewerAnimations `gorm:"type:jsonb;not null;default:'[]'" json:"animations,omitempty"`
	// ExpressionPresetsURL 表情预设 JSON 地址，与 Prefix 二选一
	PresetsURL string `gorm:"type:text" json:"expressionPresetsUrl,omitempty"`
	// ExpressionPresetsPrefix R2 上存放 .anim 的目录前缀
	PresetsPrefix string `gorm:"type:varchar(128)" json:"expressionPresetsPrefix,omitempty"`
	// Enabled 不写 default:true：GORM 遇到带默认值的零值会跳过插入，
	// 导致「创建时就停用」被数据库默认值改回 true。默认值由 service 层给出。
	Enabled   bool `gorm:"not null" json:"enabled"`
	SortOrder int  `gorm:"not null;default:0" json:"sortOrder"`
	// AssetsVersion 预设文件变更计数，前端据此让 SWR 缓存失效
	AssetsVersion int       `gorm:"not null;default:0" json:"assetsVersion"`
	CreatedAt     time.Time `gorm:"not null;default:now()" json:"createdAt"`
	UpdatedAt     time.Time `gorm:"not null;default:now()" json:"updatedAt"`
}

// ViewerModelInput 创建模型的入参
type ViewerModelInput struct {
	Slug                    string            `json:"slug" binding:"required"`
	Name                    string            `json:"name" binding:"required"`
	URL                     string            `json:"url" binding:"required"`
	BundleURL               string            `json:"bundleUrl"`
	ThumbnailURL            string            `json:"thumbnailUrl"`
	RotationY               *float64          `json:"rotationY"`
	PivotNode               string            `json:"pivotNode"`
	InteractiveChains       []string          `json:"interactiveChains"`
	Parts                   []ViewerPart      `json:"parts"`
	Animations              []ViewerAnimation `json:"animations"`
	ExpressionPresetsURL    string            `json:"expressionPresetsUrl"`
	ExpressionPresetsPrefix string            `json:"expressionPresetsPrefix"`
	Enabled                 *bool             `json:"enabled"`
	SortOrder               *int              `json:"sortOrder"`
}

// NullableFloat64 用于更新接口区分「未提供」与显式 null（清空 rotationY）
type NullableFloat64 struct {
	Set   bool
	Value *float64
}

func (n *NullableFloat64) UnmarshalJSON(data []byte) error {
	n.Set = true
	var value *float64
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	n.Value = value
	return nil
}

// ViewerModelUpdate 更新模型的入参（指针字段区分"未提供"和"零值"）
type ViewerModelUpdate struct {
	Name                    *string           `json:"name"`
	URL                     *string           `json:"url"`
	BundleURL               *string           `json:"bundleUrl"`
	ThumbnailURL            *string           `json:"thumbnailUrl"`
	RotationY               NullableFloat64   `json:"rotationY"`
	PivotNode               *string           `json:"pivotNode"`
	InteractiveChains       []string          `json:"interactiveChains"`
	Parts                   []ViewerPart      `json:"parts"`
	Animations              []ViewerAnimation `json:"animations"`
	ExpressionPresetsURL    *string           `json:"expressionPresetsUrl"`
	ExpressionPresetsPrefix *string           `json:"expressionPresetsPrefix"`
	Enabled                 *bool             `json:"enabled"`
	SortOrder               *int              `json:"sortOrder"`
}

// ViewerModelPatch 部分更新用的类型化补丁（nil 表示不更新）
type ViewerModelPatch struct {
	Name              *string           `json:"name" gorm:"type:varchar(64)"`
	URL               *string           `json:"url" gorm:"type:text"`
	BundleURL         *string           `json:"bundleUrl" gorm:"type:text"`
	ThumbnailURL      *string           `json:"thumbnailUrl" gorm:"type:text"`
	RotationY         *float64          `json:"rotationY" gorm:"type:real"`
	ClearRotationY    bool              `json:"-"`
	PivotNode         *string           `json:"pivotNode" gorm:"type:varchar(64)"`
	InteractiveChains *ViewerChains     `json:"interactiveChains" gorm:"type:jsonb"`
	Parts             *ViewerParts      `json:"parts" gorm:"type:jsonb"`
	Animations        *ViewerAnimations `json:"animations" gorm:"type:jsonb"`
	PresetsURL        *string           `json:"expressionPresetsUrl" gorm:"type:text"`
	PresetsPrefix     *string           `json:"expressionPresetsPrefix" gorm:"type:varchar(128)"`
	Enabled           *bool             `json:"enabled"`
	SortOrder         *int              `json:"sortOrder"`
	UpdatedAt         *time.Time        `json:"-" gorm:"type:timestamptz"`
}
