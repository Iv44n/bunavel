export const isSuccess = (status: string) => status === 'default' || /^[123]/.test(status);
