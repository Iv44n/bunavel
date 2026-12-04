// NestJS 12. ADAPTER=node|fastify|express picks the HTTP adapter; runs on Node (dist/) or Bun (main.ts).
import 'reflect-metadata';
import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, Param, Post, type PipeTransform } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NodeAdapter } from '@nestjs/platform-node';
import type { z } from 'zod';
import { CreateUser, PORT } from '../schema';

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value);
    if (!r.success) throw new BadRequestException(r.error.issues);
    return r.data;
  }
}

@Injectable()
class UsersService {
  find(id: string) {
    return { id, name: 'Ada' };
  }
}

@Controller()
class AppController {
  constructor(private readonly users: UsersService) {}

  @Get('/health')
  health() {
    return 'ok';
  }

  @Get('/users/:id')
  get(@Param('id') id: string) {
    return this.users.find(id);
  }

  @Post('/users')
  @HttpCode(201)
  create(@Body(new ZodPipe(CreateUser)) body: z.output<typeof CreateUser>) {
    return { id: 1, ...body };
  }
}

@Module({ providers: [UsersService], controllers: [AppController] })
class AppModule {}

const adapter = process.env.ADAPTER ?? 'fastify';
const app =
  adapter === 'express'
    ? await NestFactory.create(AppModule, { logger: false })
    : await NestFactory.create(AppModule, adapter === 'node' ? new NodeAdapter() : new FastifyAdapter(), { logger: false });
await app.listen(PORT, '127.0.0.1');
