import { Module } from 'bunavel';
import { RedisKeys } from './redis-keys';

@Module({ global: true, providers: [RedisKeys], exports: [RedisKeys] })
export class RedisKeysModule {}
