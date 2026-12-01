package handler

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
	"mahirofox-blog/backend-go/internal/service"
)

// ListMoviesHandler GET /api/movies?page=&pageSize=&search=&tag=
// 返回 { items, currentPage, totalPages, totalItems, tags }。
// pageSize 缺省（0）表示不分页、返回全部，后台与 sitemap 依赖这个行为。
func ListMoviesHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		page, _ := strconv.Atoi(c.Query("page"))
		pageSize, _ := strconv.Atoi(c.Query("pageSize"))

		result, err := service.ListMovies(c.Request.Context(), store, model.MovieQuery{
			Page:     page,
			PageSize: pageSize,
			Search:   strings.TrimSpace(c.Query("search")),
			Tag:      strings.TrimSpace(c.Query("tag")),
		})
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "获取电影列表失败"})
			return
		}
		c.JSON(http.StatusOK, result)
	}
}

// GetMovieHandler GET /api/movies/:id
func GetMovieHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("id")
		m, err := service.GetMovie(c.Request.Context(), store, id)
		if err != nil {
			if errors.Is(err, repository.ErrMovieNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "电影不存在"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "获取电影失败"})
			return
		}
		c.JSON(http.StatusOK, m)
	}
}

// CreateMovieHandler POST /api/movies
func CreateMovieHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		var input model.MovieInput
		if err := c.ShouldBindJSON(&input); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error":   "请求参数无效",
				"details": err.Error(),
			})
			return
		}
		m, err := service.CreateMovie(c.Request.Context(), store, input)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusCreated, m)
	}
}

// UpdateMovieHandler PUT /api/movies/:id
func UpdateMovieHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("id")
		var input model.MovieUpdate
		if err := c.ShouldBindJSON(&input); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error":   "请求参数无效",
				"details": err.Error(),
			})
			return
		}
		m, err := service.UpdateMovie(c.Request.Context(), store, id, input)
		if err != nil {
			if errors.Is(err, repository.ErrMovieNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "电影不存在"})
				return
			}
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, m)
	}
}

// DeleteMovieHandler DELETE /api/movies/:id
func DeleteMovieHandler(store repository.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.Param("id")
		if err := service.DeleteMovie(c.Request.Context(), store, id); err != nil {
			if errors.Is(err, repository.ErrMovieNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "电影不存在"})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "删除失败"})
			return
		}
		c.Status(http.StatusNoContent)
	}
}
