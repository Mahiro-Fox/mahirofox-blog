package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
	"mahirofox-blog/backend-go/internal/service"
)

// ListPublicViewerModelsHandler GET /api/viewer-models
// 只返回启用的模型，按 sort_order 升序，供前台预览器直接使用。
func ListPublicViewerModelsHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		items, err := service.ListViewerModels(c.Request.Context(), store, true)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "获取模型列表失败"})
			return
		}
		c.JSON(http.StatusOK, items)
	}
}

// ListViewerModelsHandler GET /api/admin/viewer-models
// 后台列表包含禁用的模型。
func ListViewerModelsHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		items, err := service.ListViewerModels(c.Request.Context(), store, false)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "获取模型列表失败"})
			return
		}
		c.JSON(http.StatusOK, items)
	}
}

// GetViewerModelHandler GET /api/admin/viewer-models/:id
func GetViewerModelHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		slug := c.Param("id")
		m, err := service.GetViewerModel(c.Request.Context(), store, slug)
		if err != nil {
			if errors.Is(err, repository.ErrViewerModelNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "模型不存在"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "获取模型失败"})
			return
		}
		c.JSON(http.StatusOK, m)
	}
}

// CreateViewerModelHandler POST /api/admin/viewer-models
func CreateViewerModelHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		var input model.ViewerModelInput
		if err := c.ShouldBindJSON(&input); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error":   "请求参数无效",
				"details": err.Error(),
			})
			return
		}
		m, err := service.CreateViewerModel(c.Request.Context(), store, input)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusCreated, m)
	}
}

// UpdateViewerModelHandler PUT /api/admin/viewer-models/:id
func UpdateViewerModelHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		slug := c.Param("id")
		var input model.ViewerModelUpdate
		if err := c.ShouldBindJSON(&input); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error":   "请求参数无效",
				"details": err.Error(),
			})
			return
		}
		m, err := service.UpdateViewerModel(c.Request.Context(), store, slug, input)
		if err != nil {
			if errors.Is(err, repository.ErrViewerModelNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "模型不存在"})
				return
			}
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, m)
	}
}

// DeleteViewerModelHandler DELETE /api/admin/viewer-models/:id
func DeleteViewerModelHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		slug := c.Param("id")
		if err := service.DeleteViewerModel(c.Request.Context(), store, slug); err != nil {
			if errors.Is(err, repository.ErrViewerModelNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "模型不存在"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "删除失败"})
			return
		}
		c.Status(http.StatusNoContent)
	}
}

// IncrementViewerModelAssetsVersionHandler POST /api/admin/viewer-models/:id/assets-version
// 预设文件上传/删除后由后台调用，自增版本号并返回新值。
func IncrementViewerModelAssetsVersionHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		slug := c.Param("id")
		version, err := service.IncrementViewerModelAssetsVersion(
			c.Request.Context(), store, slug,
		)
		if err != nil {
			if errors.Is(err, repository.ErrViewerModelNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "模型不存在"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "更新资源版本失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"assetsVersion": version})
	}
}
