import { join } from 'node:path';
import type { Schematic } from '../interfaces/schematic.interface';

export const mailSchematic: Schematic = {
  name: 'mail',
  aliases: ['email', 'template'],
  description: 'A React Email template for Mailer (bunavel/mail)',
  folder: false,
  defaultPath: 'emails',
  run(ctx) {
    const { kebab, pascal } = ctx.names;

    ctx.tree.create(
      join(ctx.dir, `${kebab}.tsx`),
      `import { Body, Container, Head, Heading, Html, Preview, Text } from 'react-email';

export interface ${pascal}Props {
  name: string;
}

export function ${pascal}({ name }: ${pascal}Props) {
  return (
    <Html lang="en">
      <Head />
      <Preview>Hello, {name}</Preview>
      <Body style={{ fontFamily: 'sans-serif' }}>
        <Container>
          <Heading>Hello, {name}!</Heading>
          <Text>This is the ${kebab} email.</Text>
        </Container>
      </Body>
    </Html>
  );
}

${pascal}.PreviewProps = { name: 'Ada' } satisfies ${pascal}Props;
`,
    );

    return {
      notes: [
        `Send it with inject(Mailer).send({ to, subject, react: template(${pascal}, { name }) }) (from 'bunavel/mail').`,
        'Templates need React Email: bun add react-email react react-dom && bun add -d @types/react',
      ],
    };
  },
};
