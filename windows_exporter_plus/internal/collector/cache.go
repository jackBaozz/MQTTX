package collector

import "time"

// Failed refreshes do not move the deadline or erase the last good snapshot.
type cache[T any] struct {
	value   T
	expires time.Time
}

func (c *cache[T]) get(now time.Time, ttl time.Duration, read func() (T, error)) (T, error) {
	if now.Before(c.expires) {
		return c.value, nil
	}
	v, err := read()
	if err != nil {
		return c.value, err
	}
	c.value = v
	c.expires = now.Add(ttl)
	return v, nil
}
