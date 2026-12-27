#pragma once
#include <stdint.h>
#include <stddef.h>
typedef struct TaktRooms TaktRooms;
int takt_rooms_is_test(void);
TaktRooms *takt_rooms_new(const char *path);
uint8_t *takt_rooms_run(TaktRooms *rooms, const uint8_t *data, size_t count, size_t *size);
void takt_rooms_free(uint8_t *buffer, size_t size);
void takt_rooms_close(TaktRooms *rooms);
